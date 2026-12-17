// Proceso en segundo plano que ejecuta Python (Pyodide).
// Se comunica con el terminal por mensajes y usa memoria compartida para input() y Ctrl+C.
'use strict';

const PYODIDE_URL = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/';
const RESERVADOS = new Set(['lib', 'dev', 'proc', 'usr', 'bin', 'sys', 'etc']);

let py = null;
let FS = null;
let control = null; // Int32Array: [0] = estado (0 esperando, 1 hay datos), [1] = longitud (-1 = fin de entrada)
let datos = null; // Uint8Array con el texto que llega del terminal
let entradaFija = null; // si la entrada viene de una tubería: lista de líneas
let raicesPrevias = new Set();
let raicesSistema = new Set(); // carpetas de la raíz que ya trae Pyodide
let montados = new Map(); // nombre -> nativefs
let instantanea = new Map(); // ruta -> {dir} | {datos}
const dec = new TextDecoder();
let decSalida = new TextDecoder();
let decError = new TextDecoder();

const enviar = (m, transfer) => postMessage(m, transfer || []);

// ---------- código Python auxiliar ----------
const DRIVER = `
import sys, os, traceback, builtins, js

def _tc_input(prompt=''):
    # input() propio: lee del terminal y lanza EOFError con Ctrl+D, como el Python real
    if prompt:
        sys.stdout.write(str(prompt))
    sys.stdout.flush()
    linea = js.tc_leer_linea()
    if linea is None:
        raise EOFError('EOF when reading a line')
    if linea == -1:
        raise KeyboardInterrupt
    return linea

builtins.input = _tc_input

def _tc_limpiar_modulos():
    # olvida los módulos del usuario para que se vuelvan a leer si se han editado
    for nombre, m in list(sys.modules.items()):
        f = getattr(m, '__file__', None)
        if isinstance(f, str) and f.startswith('/') and not f.startswith(('/lib/', '/usr/')):
            del sys.modules[nombre]

def _tc_error_usuario():
    # muestra el error como Python, sin las capas internas del terminal (archivo "<exec>")
    tipo, valor, tb = sys.exc_info()
    te = traceback.TracebackException(tipo, valor, tb)
    te.stack = traceback.StackSummary.from_list([f for f in te.stack if f.filename != '<exec>'])
    print(''.join(te.format()), end='', file=sys.stderr)

def _tc_codigo_salida(e):
    c = e.code
    if c is None:
        return 0
    if isinstance(c, int):
        return c
    print(c, file=sys.stderr)
    return 1

def _tc_ejecutar(ruta, codigo, argv, cwd):
    _tc_limpiar_modulos()
    os.chdir(cwd)
    sys.argv = list(argv)
    sys.path[0] = os.path.dirname(os.path.abspath(ruta)) if ruta else ''
    g = {'__name__': '__main__', '__builtins__': builtins}
    if ruta:
        g['__file__'] = ruta
    try:
        exec(compile(codigo, ruta or '<string>', 'exec'), g)
        return 0
    except SystemExit as e:
        return _tc_codigo_salida(e)
    except KeyboardInterrupt:
        _tc_error_usuario()
        return 130
    except BaseException:
        _tc_error_usuario()
        return 1
    finally:
        try:
            sys.stdout.flush(); sys.stderr.flush()
        except Exception:
            pass

def _tc_repl(cwd):
    import code
    _tc_limpiar_modulos()
    os.chdir(cwd)
    sys.argv = ['']
    sys.path[0] = ''
    sys.ps1, sys.ps2 = '>>> ', '... '
    banner = ('Python %s (Pyodide) en tu navegador\\n'
              'Escribe help() para la ayuda; exit() o Ctrl+D para salir.' % sys.version.split()[0])
    try:
        code.interact(banner=banner, local={'__name__': '__main__', '__builtins__': builtins}, exitmsg='')
    except SystemExit as e:
        return _tc_codigo_salida(e)
    return 0
`;

// Backend de matplotlib: plt.show() manda la imagen al terminal
const BACKEND_MPL = `
from matplotlib.backend_bases import _Backend
from matplotlib.backends.backend_agg import _BackendAgg

@_Backend.export
class _BackendTerminal(_BackendAgg):
    @staticmethod
    def show(*args, **kwargs):
        import io, js
        import matplotlib.pyplot as plt
        from pyodide.ffi import to_js
        for n in plt.get_fignums():
            b = io.BytesIO()
            plt.figure(n).savefig(b, format='png', dpi=100, bbox_inches='tight')
            js.tc_imagen(to_js(b.getvalue()))
        plt.close('all')
`;

// ---------- entrada y salida ----------
// Devuelve una línea sin el salto final; undefined si se acabó la entrada (Ctrl+D o fin de
// la tubería; en Python llega como None) o -1 si se pulsó Ctrl+C mientras se escribía.
function leerLinea() {
  if (entradaFija) {
    return entradaFija.length ? entradaFija.shift().replace(/\n$/, '') : undefined;
  }
  Atomics.store(control, 0, 0);
  enviar({ tipo: 'pedirEntrada' });
  Atomics.wait(control, 0, 0);
  const n = control[1];
  if (n === -1) return undefined;
  if (n === -2) return -1;
  return dec.decode(datos.slice(0, n));
}

// Para sys.stdin.read()/readline(): en modo terminal Pyodide no admite fin de entrada, así que
// Ctrl+D solo funciona aquí cuando la entrada viene de una tubería. input() usa tc_leer_linea.
function leerEntrada() {
  const l = leerLinea();
  if (l === -1) return '\n';
  return l === undefined ? null : l + '\n';
}
self.tc_leer_linea = leerLinea;

function configurarES(esTTY) {
  decSalida = new TextDecoder();
  decError = new TextDecoder();
  py.setStdout({ write: (b) => (enviar({ tipo: 'salida', texto: decSalida.decode(b, { stream: true }) }), b.length), isatty: esTTY });
  py.setStderr({ write: (b) => (enviar({ tipo: 'error', texto: decError.decode(b, { stream: true }) }), b.length), isatty: esTTY });
  py.setStdin({ stdin: leerEntrada, isatty: !entradaFija });
}

self.tc_imagen = (bytes) => {
  const copia = new Uint8Array(bytes);
  enviar({ tipo: 'imagen', datos: copia }, [copia.buffer]);
};

// ---------- sincronización de archivos ----------
function existe(p) {
  return FS.analyzePath(p).exists;
}
function esDir(p) {
  return FS.isDir(FS.stat(p).mode);
}
function borrarArbol(p) {
  if (!existe(p)) return;
  if (esDir(p)) {
    for (const n of FS.readdir(p)) if (n !== '.' && n !== '..') borrarArbol(p + '/' + n);
    FS.rmdir(p);
  } else FS.unlink(p);
}

async function desmontarTodo() {
  for (const [nombre, nfs] of montados) {
    try {
      await nfs.syncfs();
    } catch (e) {
      /* ignorar */
    }
    try {
      FS.unmount('/mnt/' + nombre);
    } catch (e) {
      /* ignorar */
    }
  }
  montados.clear();
}

async function prepararArchivos(nodos, montajes) {
  await desmontarTodo();
  const raices = new Set();
  for (const [p] of nodos) {
    const r = p.split('/')[1];
    if (r && !RESERVADOS.has(r)) raices.add(r);
  }
  FS.chdir('/');
  for (const r of new Set([...raicesPrevias, ...raices])) {
    const p = '/' + r;
    if (!existe(p)) continue;
    if (!esDir(p)) {
      FS.unlink(p);
      continue;
    }
    // se vacía pero no se borra: /tmp, por ejemplo, es un punto de montaje de Pyodide
    for (const n of FS.readdir(p)) if (n !== '.' && n !== '..') borrarArbol(p + '/' + n);
    if (!raices.has(r) && !raicesSistema.has(r)) {
      try {
        FS.rmdir(p);
      } catch (e) {
        /* ocupada */
      }
    }
  }
  raicesPrevias = raices;
  instantanea = new Map();
  for (const [p, tipo, contenido] of nodos) {
    const r = p.split('/')[1];
    if (!r || RESERVADOS.has(r)) continue;
    if (tipo === 'dir') {
      FS.mkdirTree(p);
      instantanea.set(p, { dir: true });
    } else {
      FS.writeFile(p, contenido);
      instantanea.set(p, { datos: contenido });
    }
  }
  for (const [nombre, handle] of montajes) {
    try {
      FS.mkdirTree('/mnt/' + nombre);
      montados.set(nombre, await py.mountNativeFS('/mnt/' + nombre, handle));
    } catch (e) {
      enviar({ tipo: 'error', texto: `Aviso: no se pudo conectar /mnt/${nombre} a Python (${e.message})\n` });
    }
  }
}

function iguales(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

async function recogerCambios() {
  for (const nfs of montados.values()) {
    try {
      await nfs.syncfs();
    } catch (e) {
      enviar({ tipo: 'error', texto: `Aviso: no se pudieron guardar cambios en /mnt (${e.message})\n` });
    }
  }
  const cambios = [];
  const vistos = new Set();
  const recorrer = (p) => {
    if (p.startsWith('/mnt/') && montados.has(p.split('/')[2])) return;
    vistos.add(p);
    if (esDir(p)) {
      if (!instantanea.has(p)) cambios.push([p, 'dir', null]);
      for (const n of FS.readdir(p)) if (n !== '.' && n !== '..') recorrer(p + '/' + n);
    } else {
      const d = FS.readFile(p);
      const prev = instantanea.get(p);
      if (!prev || prev.dir || !iguales(prev.datos, d)) cambios.push([p, 'file', d]);
    }
  };
  for (const r of FS.readdir('/')) {
    if (r === '.' || r === '..' || RESERVADOS.has(r)) continue;
    // las carpetas propias de Pyodide solo cuentan si también existen en el terminal
    if (raicesSistema.has(r) && !raicesPrevias.has(r)) continue;
    recorrer('/' + r);
  }
  const borrados = [...instantanea.keys()].filter((p) => !vistos.has(p));
  return { cambios, borrados };
}

// ---------- paquetes ----------
async function cargarImports(codigo) {
  await py.loadPackagesFromImports(codigo, {
    messageCallback: (m) => {
      if (!/already loaded|No new packages/.test(m)) enviar({ tipo: 'aviso', texto: traducirAviso(m) });
    },
    errorCallback: (m) => enviar({ tipo: 'aviso', texto: m }),
  });
  if (/^\s*(import|from)\s+(requests|urllib)/m.test(codigo)) {
    try {
      await py.loadPackage('pyodide-http', { messageCallback: () => {} });
      py.runPython('import pyodide_http; pyodide_http.patch_all()');
    } catch (e) {
      /* sin red */
    }
  }
}

function traducirAviso(m) {
  return m.replace(/^Loading /, 'Cargando ').replace(/^Loaded /, 'Cargado ').replace(/^Didn't find package /, 'No se encontró el paquete ');
}

// ---------- mensajes ----------
self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.tipo === 'iniciar') {
      control = new Int32Array(m.control);
      datos = new Uint8Array(m.datos);
      // import() en vez de importScripts: este último falla con el aislamiento activado
      const modulo = await import(PYODIDE_URL + 'pyodide.mjs');
      py = await modulo.loadPyodide({ indexURL: PYODIDE_URL, env: { HOME: '/home/usuario', MPLBACKEND: 'module://tc_backend_mpl' } });
      FS = py.FS;
      raicesSistema = new Set(FS.readdir('/'));
      py.setInterruptBuffer(new Int32Array(m.interrupcion));
      FS.mkdirTree('/lib/tc');
      FS.writeFile('/lib/tc/tc_backend_mpl.py', BACKEND_MPL);
      py.runPython("import sys; sys.path.append('/lib/tc')");
      py.runPython(DRIVER);
      if (m.paquetes && m.paquetes.length) {
        try {
          await py.loadPackage('micropip', { messageCallback: () => {} });
          const micropip = py.pyimport('micropip');
          await micropip.install(m.paquetes);
        } catch (err) {
          enviar({ tipo: 'aviso', texto: `No se pudieron cargar tus paquetes (${m.paquetes.join(', ')}): ${err.message.split('\n').pop()}` });
        }
      }
      enviar({ tipo: 'listo', version: py.runPython('import sys; sys.version.split()[0]') });
      return;
    }

    if (m.tipo === 'ejecutar') {
      entradaFija = m.entrada === null ? null : m.entrada.split(/(?<=\n)/).filter((x) => x !== '');
      configurarES(m.esTTY);
      await prepararArchivos(m.nodos, m.montajes);
      let estado = 0;
      if (m.modo === 'pip') {
        await py.loadPackage('micropip', { messageCallback: () => {} });
        estado = await py.runPythonAsync(m.codigo);
      } else if (m.modo === 'repl') {
        estado = py.globals.get('_tc_repl')(m.cwd);
      } else {
        try {
          await cargarImports(m.codigo);
        } catch (err) {
          enviar({ tipo: 'error', texto: `Aviso: ${err.message}\n` });
        }
        estado = py.globals.get('_tc_ejecutar')(m.ruta, m.codigo, m.argv, m.cwd);
      }
      const resto = decSalida.decode();
      if (resto) enviar({ tipo: 'salida', texto: resto });
      const { cambios, borrados } = await recogerCambios();
      enviar({ tipo: 'fin', estado: typeof estado === 'number' ? estado : 0, cambios, borrados });
    }
  } catch (err) {
    let cambios = [];
    let borrados = [];
    try {
      if (FS) ({ cambios, borrados } = await recogerCambios());
    } catch (e2) {
      /* nada */
    }
    let texto;
    if (err && err.message) texto = err.message;
    else {
      try {
        texto = JSON.stringify(err);
      } catch (e3) {
        texto = String(err);
      }
    }
    console.error('[python-worker]', err);
    enviar({ tipo: m.tipo === 'iniciar' ? 'falloInicio' : 'fin', estado: 1, texto, cambios, borrados });
  }
};
