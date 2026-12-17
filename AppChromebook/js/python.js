// Órdenes python y pip: conectan el terminal con Python (Pyodide) que corre en segundo plano
(function () {
  'use strict';
  const TC = (window.TC = window.TC || {});
  const def = TC.definirComando;
  const enc = new TextEncoder();
  const GRIS = '\x1b[2m\x1b[36m';
  const FIN = '\x1b[0m';
  const VERSION_PYODIDE = '314.0.8';

  const P = (TC.python = { worker: null, listo: null, version: null, historial: [] });

  function soportado() {
    return typeof SharedArrayBuffer !== 'undefined' && window.crossOriginIsolated;
  }

  function paquetesGuardados() {
    try {
      return JSON.parse(localStorage.getItem('tc-pip') || '[]');
    } catch (e) {
      return [];
    }
  }
  function guardarPaquetes(lista) {
    try {
      localStorage.setItem('tc-pip', JSON.stringify([...new Set(lista)].sort()));
    } catch (e) {
      /* nada */
    }
  }

  P.reiniciar = function () {
    if (P.worker) P.worker.terminate();
    P.worker = null;
    P.listo = null;
  };

  P.iniciar = function (term) {
    if (P.listo) return P.listo;
    P.control = new SharedArrayBuffer(8);
    P.datos = new SharedArrayBuffer(1 << 20);
    P.interrupcion = new SharedArrayBuffer(4);
    P.worker = new Worker('js/python-worker.js', { type: 'module' });
    P.listo = new Promise((resolver, rechazar) => {
      P.worker.onmessage = (e) => {
        const m = e.data;
        if (m.tipo === 'listo') {
          P.version = m.version;
          resolver();
        } else if (m.tipo === 'falloInicio') {
          P.reiniciar();
          rechazar(new Error(m.texto));
        } else if (m.tipo === 'aviso') term.escribir(GRIS + m.texto + FIN + '\n');
        else if (m.tipo === 'salida' || m.tipo === 'error') term.escribir(m.texto);
      };
      P.worker.onerror = (e) => {
        P.reiniciar();
        rechazar(new Error(e.message || 'no se pudo arrancar'));
      };
    });
    P.worker.postMessage({ tipo: 'iniciar', control: P.control, datos: P.datos, interrupcion: P.interrupcion, paquetes: paquetesGuardados() });
    return P.listo;
  };

  async function aplicarCambios(ctx, cambios, borrados) {
    const fs = ctx.fs;
    for (const p of borrados.sort().reverse()) {
      try {
        if (await fs.existe(p)) await fs.borrar(p, true);
      } catch (e) {
        /* ya no existe */
      }
    }
    for (const [p, tipo, datos] of cambios) {
      try {
        if (tipo === 'dir') {
          if (!(await fs.existe(p))) await fs.crearDir(p, true);
        } else await fs.escribir(p, datos);
      } catch (e) {
        ctx.err(`python: no se pudo guardar ${p}: ${e.message}\n`);
      }
    }
  }

  // Ejecuta algo en Python. op = { modo: 'archivo'|'codigo'|'repl'|'pip', codigo, ruta, argv }
  P.ejecutar = async function (ctx, op) {
    if (!soportado()) {
      ctx.err(
        'python: este navegador no deja usar Python aquí.\n' +
          'Abre el terminal desde su dirección web (https://...), no como archivo,\n' +
          'y recarga la página una vez.\n'
      );
      return 1;
    }
    const term = ctx.term;
    if (!P.listo) term.escribir(GRIS + 'Cargando Python… (la primera vez se descargan unos 15 MB)' + FIN + '\n');
    try {
      await P.iniciar(term);
    } catch (e) {
      ctx.err(`python: no se pudo cargar Python: ${e.message}\n¿Hay conexión a internet? La primera vez hace falta para descargarlo.\n`);
      return 1;
    }

    const fs = ctx.fs;
    const cwd = ctx.env.PWD;
    // carpetas reales que Python necesita ver
    const montajes = [];
    for (const [n, m] of fs.montajes) {
      const raiz = '/mnt/' + n;
      const usada =
        cwd === raiz || cwd.startsWith(raiz + '/') || (op.ruta && op.ruta.startsWith(raiz + '/')) || (op.codigo && op.codigo.includes(raiz));
      if (usada && (await m.permiso(false))) montajes.push([n, m.raiz]);
    }
    const ocultos = [...fs.montajes.keys()].map((n) => '/mnt/' + n);
    const nodos = [];
    for (const [p, n] of fs.local.nodos) {
      if (p === '/' || ocultos.some((o) => p === o || p.startsWith(o + '/'))) continue;
      nodos.push([p, n.type, n.type === 'file' ? n.data : null]);
    }
    nodos.sort((a, b) => (a[0] < b[0] ? -1 : 1));

    const control = new Int32Array(P.control);
    const datos = new Uint8Array(P.datos);
    const interrupcion = new Int32Array(P.interrupcion);
    Atomics.store(interrupcion, 0, 0);

    return new Promise((resolver) => {
      let terminado = false;
      let pulsaciones = 0;
      const terminar = (estado) => {
        if (terminado) return;
        terminado = true;
        ctx.sh.alInterrumpirExtra = null;
        resolver(estado);
      };
      // texto: string con la línea, null = fin de entrada (Ctrl+D), false = Ctrl+C
      const responder = (texto) => {
        if (texto === null) control[1] = -1;
        else if (texto === false) control[1] = -2;
        else {
          let b = enc.encode(texto);
          if (b.length > datos.length) b = b.slice(0, datos.length);
          datos.set(b);
          control[1] = b.length;
        }
        Atomics.store(control, 0, 1);
        Atomics.notify(control, 0);
      };

      ctx.sh.alInterrumpirExtra = () => {
        pulsaciones++;
        Atomics.store(interrupcion, 0, 2);
        if (pulsaciones >= 3) {
          P.reiniciar();
          ctx.err('\nPython no respondía y se ha reiniciado (se pierden las variables).\n');
          terminar(130);
        }
      };

      P.worker.onmessage = async (e) => {
        const m = e.data;
        switch (m.tipo) {
          case 'salida':
            ctx.out(m.texto);
            break;
          case 'error':
            ctx.err(m.texto);
            break;
          case 'aviso':
            term.escribir(GRIS + m.texto + FIN + '\n');
            break;
          case 'imagen':
            if (ctx.esTTY) term.escribirImagen(m.datos);
            else ctx.err('[gráfico omitido: la salida no va a la pantalla]\n');
            break;
          case 'pedirEntrada': {
            const linea = await term.leerLinea('', { historial: P.historial });
            if (linea === null) responder(false); // Ctrl+C mientras se escribía
            else if (linea === false) responder(null); // Ctrl+D
            else {
              if (op.modo === 'repl' && linea.trim() && P.historial[P.historial.length - 1] !== linea) P.historial.push(linea);
              responder(linea);
            }
            break;
          }
          case 'fin':
            if (m.texto) ctx.err(`python: ${m.texto}\n`);
            await aplicarCambios(ctx, m.cambios || [], m.borrados || []);
            terminar(m.estado);
            break;
        }
      };

      P.worker.postMessage({
        tipo: 'ejecutar',
        modo: op.modo,
        codigo: op.codigo || '',
        ruta: op.ruta || null,
        argv: op.argv || [''],
        cwd,
        entrada: op.modo === 'repl' ? null : op.entrada !== undefined ? op.entrada : ctx.entrada,
        esTTY: !!ctx.esTTY,
        nodos,
        montajes,
      });
    });
  };

  // ---------- órdenes ----------
  async function python(ctx) {
    const a = ctx.args;
    if (a[0] === '-V' || a[0] === '--version') {
      ctx.out(`Python ${P.version || '3.14'} (Pyodide ${VERSION_PYODIDE})\n`);
      return 0;
    }
    if (a[0] === '-m') {
      if (a[1] === 'pip') return pip(Object.assign({}, ctx, { nombre: 'pip', args: a.slice(2) }));
      const modulo = a[1];
      if (!modulo) return ctx.err('python: la opción -m necesita un argumento\n'), 2;
      return P.ejecutar(ctx, { modo: 'codigo', codigo: `import runpy; runpy.run_module(${JSON.stringify(modulo)}, run_name='__main__', alter_sys=True)`, argv: [modulo, ...a.slice(2)] });
    }
    if (a[0] === '-c') {
      if (a[1] === undefined) return ctx.err('python: la opción -c necesita un argumento\n'), 2;
      return P.ejecutar(ctx, { modo: 'codigo', codigo: a[1], argv: ['-c', ...a.slice(2)] });
    }
    let inicio = 0;
    while (a[inicio] === '-u' || a[inicio] === '-B') inicio++; // opciones sin efecto aquí
    const resto = a.slice(inicio);
    if (resto.length && resto[0] !== '-') {
      const nombre = resto[0];
      const p = ctx.resolver(nombre);
      const s = await ctx.fs.stat(p);
      if (!s) {
        ctx.err(`python: no se puede abrir el archivo '${p}': [Errno 2] No such file or directory\n`);
        return 2;
      }
      if (s.type === 'dir') {
        ctx.err(`python: '${p}' es un directorio\n`);
        return 1;
      }
      const codigo = await ctx.fs.leerTexto(p);
      return P.ejecutar(ctx, { modo: 'archivo', codigo, ruta: p, argv: [nombre, ...resto.slice(1)] });
    }
    if (ctx.entrada !== null && ctx.entrada !== undefined) {
      // echo "print(1)" | python
      return P.ejecutar(ctx, { modo: 'codigo', codigo: ctx.entrada, argv: ['-'], entrada: '' });
    }
    if (!ctx.esTTY) {
      ctx.err('python: el modo interactivo necesita la pantalla (no uses > ni |)\n');
      return 1;
    }
    return P.ejecutar(ctx, { modo: 'repl' });
  }

  async function pip(ctx) {
    const [accion, ...args] = ctx.args;
    const lista = paquetesGuardados();
    let paquetes = args.filter((x) => !x.startsWith('-'));
    const iR = args.indexOf('-r');
    if (iR >= 0) {
      const f = args[iR + 1];
      try {
        const txt = await ctx.fs.leerTexto(ctx.resolver(f));
        paquetes = paquetes.filter((x) => x !== f).concat(txt.split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean));
      } catch (e) {
        ctx.err(`pip: no se puede leer ${f}: ${e.message}\n`);
        return 1;
      }
    }
    const lit = (x) => JSON.stringify(x);
    if (accion === 'install') {
      if (!paquetes.length) return ctx.err('pip: indica qué paquete instalar, p. ej.: pip install numpy\n'), 1;
      const codigo = `
import sys, micropip
_ok = 1
try:
    await micropip.install(${lit(paquetes)}, keep_going=True)
    print('Instalado correctamente: ' + ', '.join(${lit(paquetes)}))
    _ok = 0
except Exception as e:
    print('ERROR: ' + str(e), file=sys.stderr)
_ok
`;
      const estado = await P.ejecutar(ctx, { modo: 'pip', codigo });
      if (estado === 0) guardarPaquetes(lista.concat(paquetes.map((x) => x.split(/[<>=!~ ]/)[0])));
      return estado;
    }
    if (accion === 'uninstall') {
      if (!paquetes.length) return ctx.err('pip: indica qué paquete desinstalar\n'), 1;
      const codigo = `
import sys, micropip
_ok = 0
for _p in ${lit(paquetes)}:
    try:
        micropip.uninstall(_p)
        print('Desinstalado: ' + _p)
    except Exception as e:
        print('ERROR: ' + str(e), file=sys.stderr); _ok = 1
_ok
`;
      guardarPaquetes(lista.filter((x) => !paquetes.includes(x)));
      return P.ejecutar(ctx, { modo: 'pip', codigo });
    }
    if (accion === 'list' || accion === 'freeze') {
      const formato = accion === 'list' ? "f'{n:<28} {p.version}'" : "f'{n}=={p.version}'";
      const cab = accion === 'list' ? "print(f\"{'Paquete':<28} Versión\"); print('-' * 28 + ' ' + '-' * 10)\n" : '';
      const codigo = `import micropip\n${cab}for n, p in sorted(micropip.list().items()):\n    print(${formato})\n0`;
      return P.ejecutar(ctx, { modo: 'pip', codigo });
    }
    ctx.err(
      'Uso:\n  pip install PAQUETE...      instala paquetes (de Pyodide o de PyPI)\n  pip install -r requisitos.txt\n' +
        '  pip uninstall PAQUETE...\n  pip list                    paquetes instalados\n  pip freeze\n'
    );
    return accion ? 1 : 0;
  }

  const opcionesPython = [
    ['(sin nada)', 'abre el modo interactivo >>> (sal con exit() o Ctrl+D)'],
    ['ARCHIVO.py [ARGS]', 'ejecuta un script; los argumentos están en sys.argv'],
    ['-c CÓDIGO', "ejecuta código, p. ej.: python -c 'print(2**100)'"],
    ['-m MÓDULO', 'ejecuta un módulo, p. ej.: python -m calendar'],
    ['-V', 'muestra la versión'],
    ['', 'input() funciona escribiendo en el terminal. Ctrl+C detiene el programa.'],
    ['', 'Los import de numpy, pandas, matplotlib... se cargan solos. Otros: pip install.'],
    ['', 'plt.show() dibuja la gráfica en el terminal.'],
    ['', 'Python ve tus archivos del terminal y las carpetas de /mnt que uses.'],
  ];
  def('python', 'Python', 'intérprete de Python 3', 'python [ARCHIVO.py | -c CÓDIGO | -m MÓDULO] [ARGUMENTOS]...', opcionesPython, python);
  def('python3', 'Python', 'igual que python', 'python3 ...', opcionesPython, python);
  const opcionesPip = [
    ['install PAQUETE...', 'instala paquetes (se recuerdan para la próxima vez)'],
    ['install -r ARCHIVO', 'instala los paquetes listados en un archivo'],
    ['uninstall PAQUETE...', 'desinstala'],
    ['list / freeze', 'muestra los paquetes instalados'],
    ['', 'Solo funcionan paquetes de Python puro o los incluidos en Pyodide (numpy, pandas, scipy...).'],
  ];
  def('pip', 'Python', 'instala librerías de Python', 'pip install|uninstall|list [PAQUETE]...', opcionesPip, pip);
  def('pip3', 'Python', 'igual que pip', 'pip3 ...', opcionesPip, pip);
})();
