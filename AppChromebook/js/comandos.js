// Órdenes disponibles en el terminal
(function () {
  'use strict';
  const TC = (window.TC = window.TC || {});
  const { ruta, FsError } = TC;

  // ---------- utilidades ----------
  const C = {}; // nombre -> definición
  TC.comandos = C;

  const COLOR = {
    dir: '\x1b[1;34m',
    exe: '\x1b[1;32m',
    rojo: '\x1b[1;31m',
    verde: '\x1b[32m',
    magenta: '\x1b[35m',
    cian: '\x1b[36m',
    inverso: '\x1b[7m',
    fin: '\x1b[0m',
  };
  const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const MESES_LARGOS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  const DIAS_LARGOS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

  // Define una orden. Todas (menos echo y printf) responden a --help con su ayuda.
  function def(nombre, categoria, desc, uso, opciones, run) {
    const conAyuda = nombre !== 'echo' && nombre !== 'printf';
    C[nombre] = {
      categoria,
      desc,
      uso,
      opciones: opciones || [],
      run: conAyuda
        ? (ctx) => (ctx.args[0] === '--help' ? (ctx.out(textoAyuda(nombre)), 0) : run(ctx))
        : run,
    };
  }
  TC.definirComando = def;

  // Analiza opciones estilo GNU: -abc, -n 5, -n5, --largo, --largo=valor
  function opciones(args, cortas, conValor, largas) {
    conValor = conValor || '';
    largas = largas || {};
    const o = {};
    const resto = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '--') {
        resto.push(...args.slice(i + 1));
        break;
      }
      if (a.startsWith('--') && a.length > 2) {
        const eq = a.indexOf('=');
        const k = eq >= 0 ? a.slice(2, eq) : a.slice(2);
        const m = largas[k];
        if (m === undefined) return { error: `opción no reconocida «${a}»` };
        if (conValor.includes(m)) {
          if (eq >= 0) o[m] = a.slice(eq + 1);
          else if (i + 1 < args.length) o[m] = args[++i];
          else return { error: `la opción «--${k}» requiere un argumento` };
        } else o[m] = true;
        continue;
      }
      if (a.startsWith('-') && a.length > 1) {
        for (let j = 1; j < a.length; j++) {
          const ch = a[j];
          if (conValor.includes(ch)) {
            const v = a.slice(j + 1);
            if (v) o[ch] = v;
            else if (i + 1 < args.length) o[ch] = args[++i];
            else return { error: `la opción requiere un argumento -- «${ch}»` };
            break;
          }
          if (!cortas.includes(ch)) return { error: `opción incorrecta -- «${ch}»` };
          o[ch] = true;
        }
        continue;
      }
      resto.push(a);
    }
    return { o, resto };
  }

  function fallo(ctx, msg) {
    ctx.err(`${ctx.nombre}: ${msg}\nPrueba «${ctx.nombre} --help» para más información.\n`);
    return 1;
  }

  function humano(n) {
    if (n < 1024) return String(n);
    const u = ['K', 'M', 'G', 'T'];
    let i = -1;
    do {
      n /= 1024;
      i++;
    } while (n >= 1024 && i < u.length - 1);
    return (n < 10 ? (Math.ceil(n * 10) / 10).toFixed(1) : String(Math.ceil(n))) + u[i];
  }

  const dos = (n) => String(n).padStart(2, '0');

  function fechaLs(ms) {
    if (!ms) return '     -      ';
    const d = new Date(ms);
    const seisMeses = 182 * 24 * 3600 * 1000;
    const reciente = Math.abs(Date.now() - ms) < seisMeses;
    const cola = reciente ? `${dos(d.getHours())}:${dos(d.getMinutes())}` : ' ' + d.getFullYear();
    return `${MESES[d.getMonth()]} ${String(d.getDate()).padStart(2)} ${cola}`;
  }

  function fechaLarga(ms) {
    if (!ms) return '-';
    const d = new Date(ms);
    return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())} ${dos(d.getHours())}:${dos(d.getMinutes())}:${dos(d.getSeconds())}`;
  }

  function lineas(texto) {
    if (texto === '') return [];
    const l = texto.split('\n');
    if (l[l.length - 1] === '') l.pop();
    return l;
  }

  const unirLineas = (ls) => (ls.length ? ls.join('\n') + '\n' : '');

  function escaparRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // Expresión regular básica (BRE, estilo grep/sed) a expresión de JavaScript
  function breAJs(s) {
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '\\' && i + 1 < s.length) {
        const n = s[i + 1];
        if ('(){}|+?'.includes(n)) out += n;
        else if (n === '<' || n === '>') out += '\\b';
        else out += '\\' + n;
        i++;
        continue;
      }
      if ('(){}|+?'.includes(c)) out += '\\' + c;
      else out += c;
    }
    return out;
  }

  // Lee el contenido de los archivos indicados (o la entrada estándar)
  async function leerFuentes(ctx, archivos) {
    const out = [];
    let estado = 0;
    if (!archivos.length) archivos = ['-'];
    for (const a of archivos) {
      if (a === '-') {
        out.push({ nombre: '(entrada estándar)', texto: ctx.entrada || '' });
        continue;
      }
      const p = ctx.resolver(a);
      try {
        out.push({ nombre: a, texto: await ctx.fs.leerTexto(p), ruta: p });
      } catch (e) {
        ctx.err(`${ctx.nombre}: ${a}: ${e.message}\n`);
        estado = 1;
      }
    }
    return { fuentes: out, estado };
  }

  function anchoTerminal(ctx) {
    return (ctx.term && ctx.term.columnas && ctx.term.columnas()) || 80;
  }

  function enColumnas(nombres, visibles, ancho) {
    if (!nombres.length) return '';
    const largo = Math.max(...nombres.map((n) => n.length)) + 2;
    const cols = Math.max(1, Math.floor(ancho / largo));
    const filas = Math.ceil(nombres.length / cols);
    let out = '';
    for (let f = 0; f < filas; f++) {
      let linea = '';
      for (let c = 0; c < cols; c++) {
        const i = c * filas + f;
        if (i >= nombres.length) break;
        const ultimo = (c + 1) * filas + f >= nombres.length;
        linea += visibles[i] + (ultimo ? '' : ' '.repeat(largo - nombres[i].length));
      }
      out += linea + '\n';
    }
    return out;
  }

  function colorNombre(e, tty) {
    if (!tty) return e.name;
    if (e.type === 'dir') return COLOR.dir + e.name + COLOR.fin;
    if (/\.sh$/.test(e.name)) return COLOR.exe + e.name + COLOR.fin;
    return e.name;
  }

  // =====================================================================
  // NAVEGACIÓN
  // =====================================================================
  def('ls', 'Navegación', 'muestra el contenido de un directorio', 'ls [OPCIÓN]... [FICHERO]...', [
    ['-a', 'muestra también los archivos ocultos (los que empiezan por .)'],
    ['-A', 'como -a pero sin . ni ..'],
    ['-l', 'formato largo: permisos, tamaño y fecha'],
    ['-h', 'tamaños legibles (1K, 2,5M...) junto con -l'],
    ['-t', 'ordena por fecha de modificación'],
    ['-S', 'ordena por tamaño'],
    ['-r', 'invierte el orden'],
    ['-R', 'lista los subdirectorios de forma recursiva'],
    ['-d', 'muestra los directorios en sí, no su contenido'],
    ['-1', 'un nombre por línea'],
    ['-F', 'añade / a los directorios'],
  ], async (ctx) => {
    const { o, resto, error } = opciones(ctx.args, 'aAlhtSrRd1F', '', {
      all: 'a', 'almost-all': 'A', 'human-readable': 'h', reverse: 'r', recursive: 'R', directory: 'd',
    });
    if (error) return fallo(ctx, error);
    const tty = ctx.esTTY;
    let estado = 0;
    const objetivos = resto.length ? resto : ['.'];
    const archivos = [];
    const dirs = [];
    for (const t of objetivos) {
      const p = ctx.resolver(t);
      let s;
      try {
        s = await ctx.fs.stat(p);
      } catch (e) {
        ctx.err(`ls: no se puede acceder a '${t}': ${e.message}\n`);
        estado = 2;
        continue;
      }
      if (!s) {
        ctx.err(`ls: no se puede acceder a '${t}': No existe el archivo o el directorio\n`);
        estado = 2;
        continue;
      }
      if (s.type === 'dir' && !o.d) dirs.push({ t, p });
      else archivos.push(Object.assign({ name: t }, s));
    }

    const ordenar = (lista) => {
      lista.sort((a, b) => a.name.replace(/^\./, '').localeCompare(b.name.replace(/^\./, ''), 'es'));
      if (o.t) lista.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
      if (o.S) lista.sort((a, b) => b.size - a.size);
      if (o.r) lista.reverse();
      return lista;
    };

    const imprimir = (lista) => {
      if (!lista.length) return;
      const sufijo = (e) => (o.F && e.type === 'dir' ? '/' : '');
      if (o.l) {
        const tam = lista.map((e) => (o.h ? humano(e.size) : String(e.size)));
        const w = Math.max(...tam.map((t) => t.length));
        const u = ctx.env.USER || 'usuario';
        lista.forEach((e, i) => {
          const perm = e.type === 'dir' ? 'drwxr-xr-x' : /\.sh$/.test(e.name) ? '-rwxr-xr-x' : '-rw-r--r--';
          ctx.out(`${perm} 1 ${u} ${u} ${tam[i].padStart(w)} ${fechaLs(e.mtime)} ${colorNombre(e, tty)}${sufijo(e)}\n`);
        });
      } else if (tty && !o['1']) {
        ctx.out(enColumnas(lista.map((e) => e.name + sufijo(e)), lista.map((e) => colorNombre(e, tty) + sufijo(e)), anchoTerminal(ctx)));
      } else {
        for (const e of lista) ctx.out(colorNombre(e, tty) + sufijo(e) + '\n');
      }
    };

    ordenar(archivos);
    imprimir(archivos);
    let primero = !archivos.length;
    const cabecera = objetivos.length > 1 || o.R;

    const listarDir = async (mostrar, p) => {
      if (ctx.interrumpido()) return;
      let lista;
      try {
        lista = await ctx.fs.listar(p);
      } catch (e) {
        ctx.err(`ls: no se puede abrir el directorio '${mostrar}': ${e.message}\n`);
        estado = 2;
        return;
      }
      lista = lista.filter((e) => o.a || o.A || !e.name.startsWith('.'));
      ordenar(lista);
      if (o.a) {
        lista.unshift({ name: '..', type: 'dir', size: 0, mtime: null }, { name: '.', type: 'dir', size: 0, mtime: null });
        lista.unshift(lista.splice(1, 1)[0]);
      }
      if (!primero) ctx.out('\n');
      primero = false;
      if (cabecera) ctx.out(`${mostrar}:\n`);
      if (o.l) {
        const total = lista.reduce((t, e) => t + Math.ceil(e.size / 1024) * 1, 0);
        ctx.out(`total ${o.h ? humano(total * 1024) : total}\n`);
      }
      imprimir(lista);
      if (o.R) {
        for (const e of lista) {
          if (e.type === 'dir' && e.name !== '.' && e.name !== '..') {
            await listarDir(mostrar === '/' ? '/' + e.name : `${mostrar}/${e.name}`, ruta.unir(p, e.name));
          }
        }
      }
    };

    if (archivos.length && dirs.length) primero = false;
    for (const d of dirs) await listarDir(d.t, d.p);
    return estado;
  });

  def('cd', 'Navegación', 'cambia el directorio de trabajo', 'cd [DIRECTORIO]', [
    ['(sin nada)', 'va a tu carpeta personal (~)'],
    ['-', 'vuelve al directorio anterior'],
    ['..', 'sube un nivel'],
  ], async (ctx) => {
    let destino = ctx.args[0];
    if (ctx.args.length > 1) {
      ctx.err('bash: cd: demasiados argumentos\n');
      return 1;
    }
    if (destino === undefined || destino === '') destino = ctx.env.HOME;
    if (destino === '-') {
      if (!ctx.env.OLDPWD) {
        ctx.err('bash: cd: OLDPWD no está establecido\n');
        return 1;
      }
      destino = ctx.env.OLDPWD;
      ctx.out(destino + '\n');
    }
    const p = ctx.resolver(destino);
    const s = await ctx.fs.stat(p);
    if (!s) {
      ctx.err(`bash: cd: ${destino}: No existe el archivo o el directorio\n`);
      return 1;
    }
    if (s.type !== 'dir') {
      ctx.err(`bash: cd: ${destino}: No es un directorio\n`);
      return 1;
    }
    ctx.env.OLDPWD = ctx.env.PWD;
    ctx.env.PWD = p;
    return 0;
  });

  def('pwd', 'Navegación', 'muestra la ruta del directorio actual', 'pwd', [], async (ctx) => {
    ctx.out(ctx.env.PWD + '\n');
  });

  def('tree', 'Navegación', 'muestra los directorios en forma de árbol', 'tree [-a] [-d] [-L NIVEL] [DIRECTORIO]...', [
    ['-a', 'incluye archivos ocultos'],
    ['-d', 'solo directorios'],
    ['-L N', 'profundidad máxima'],
  ], async (ctx) => {
    const { o, resto, error } = opciones(ctx.args, 'ad', 'L');
    if (error) return fallo(ctx, error);
    const maximo = o.L ? parseInt(o.L, 10) : Infinity;
    if (o.L && !(maximo > 0)) return fallo(ctx, 'el nivel debe ser mayor que 0');
    let nd = 0;
    let nf = 0;
    const tty = ctx.esTTY;
    const rama = async (p, prefijo, nivel) => {
      if (ctx.interrumpido()) return;
      let lista;
      try {
        lista = await ctx.fs.listar(p);
      } catch (e) {
        ctx.out(`${prefijo}[error: ${e.message}]\n`);
        return;
      }
      lista = lista.filter((e) => (o.a || !e.name.startsWith('.')) && (!o.d || e.type === 'dir'));
      for (let i = 0; i < lista.length; i++) {
        const e = lista[i];
        const ult = i === lista.length - 1;
        ctx.out(prefijo + (ult ? '└── ' : '├── ') + colorNombre(e, tty) + '\n');
        if (e.type === 'dir') {
          nd++;
          if (nivel < maximo) await rama(ruta.unir(p, e.name), prefijo + (ult ? '    ' : '│   '), nivel + 1);
        } else nf++;
      }
    };
    let estado = 0;
    for (const t of resto.length ? resto : ['.']) {
      const p = ctx.resolver(t);
      if (!(await ctx.fs.esDir(p))) {
        ctx.err(`${t}  [error al abrir el directorio]\n`);
        estado = 2;
        continue;
      }
      ctx.out((tty ? COLOR.dir + t + COLOR.fin : t) + '\n');
      await rama(p, '', 1);
    }
    ctx.out(`\n${nd} ${nd === 1 ? 'directorio' : 'directorios'}` + (o.d ? '\n' : `, ${nf} ${nf === 1 ? 'archivo' : 'archivos'}\n`));
    return estado;
  });

  // =====================================================================
  // ARCHIVOS
  // =====================================================================
  def('mkdir', 'Archivos', 'crea directorios', 'mkdir [-p] [-v] DIRECTORIO...', [
    ['-p', 'crea también los directorios padre que falten, sin error si ya existe'],
    ['-v', 'informa de cada directorio creado'],
  ], async (ctx) => {
    const { o, resto, error } = opciones(ctx.args, 'pv', '', { parents: 'p', verbose: 'v' });
    if (error) return fallo(ctx, error);
    if (!resto.length) return fallo(ctx, 'falta un operando');
    let estado = 0;
    for (const t of resto) {
      try {
        await ctx.fs.crearDir(ctx.resolver(t), !!o.p);
        if (o.v) ctx.out(`mkdir: se ha creado el directorio '${t}'\n`);
      } catch (e) {
        ctx.err(`mkdir: no se puede crear el directorio «${t}»: ${e.message}\n`);
        estado = 1;
      }
    }
    return estado;
  });

  def('touch', 'Archivos', 'crea un archivo vacío o actualiza su fecha', 'touch FICHERO...', [], async (ctx) => {
    const { resto, error } = opciones(ctx.args, 'acm');
    if (error) return fallo(ctx, error);
    if (!resto.length) return fallo(ctx, 'falta un operando de fichero');
    let estado = 0;
    for (const t of resto) {
      try {
        await ctx.fs.tocar(ctx.resolver(t));
      } catch (e) {
        ctx.err(`touch: no se puede efectuar 'touch' sobre '${t}': ${e.message}\n`);
        estado = 1;
      }
    }
    return estado;
  });

  async function copiarOMover(ctx, mover) {
    const n = ctx.nombre;
    const { o, resto, error } = opciones(ctx.args, mover ? 'vnf' : 'rRvnf', '', { recursive: 'r', verbose: 'v', 'no-clobber': 'n', force: 'f' });
    if (error) return fallo(ctx, error);
    if (!resto.length) return fallo(ctx, 'falta un operando de archivo');
    if (resto.length === 1) return fallo(ctx, `falta el operando de archivo de destino después de '${resto[0]}'`);
    const destino = resto.pop();
    const pd = ctx.resolver(destino);
    const sd = await ctx.fs.stat(pd);
    const destinoEsDir = !!sd && sd.type === 'dir';
    if (resto.length > 1 && !destinoEsDir) {
      ctx.err(`${n}: el destino '${destino}' no es un directorio\n`);
      return 1;
    }
    const recursivo = mover || o.r || o.R;
    let estado = 0;
    for (const src of resto) {
      if (ctx.interrumpido()) break;
      const ps = ctx.resolver(src);
      const ss = await ctx.fs.stat(ps);
      if (!ss) {
        ctx.err(`${n}: no se puede efectuar 'stat' sobre '${src}': No existe el archivo o el directorio\n`);
        estado = 1;
        continue;
      }
      if (ss.type === 'dir' && !recursivo) {
        ctx.err(`${n}: -r no especificado; se omite el directorio '${src}'\n`);
        estado = 1;
        continue;
      }
      const objetivo = destinoEsDir ? ruta.unir(pd, ruta.basename(ps)) : pd;
      if (objetivo === ps) {
        ctx.err(`${n}: '${src}' y '${destino}' son el mismo fichero\n`);
        estado = 1;
        continue;
      }
      const st = await ctx.fs.stat(objetivo);
      if (st && o.n) continue;
      if (st && st.type === 'dir' && ss.type !== 'dir') {
        ctx.err(`${n}: no se puede sobrescribir el directorio '${objetivo}' con un no directorio\n`);
        estado = 1;
        continue;
      }
      if (st && st.type !== 'dir' && ss.type === 'dir') {
        ctx.err(`${n}: no se puede sobrescribir el no directorio '${objetivo}' con el directorio '${src}'\n`);
        estado = 1;
        continue;
      }
      try {
        if (mover) await ctx.fs.mover(ps, objetivo);
        else await ctx.fs.copiar(ps, objetivo);
        if (o.v) ctx.out(`${mover ? 'renombrado ' : ''}'${src}' -> '${objetivo}'\n`);
      } catch (e) {
        ctx.err(`${n}: no se puede ${mover ? 'mover' : 'copiar'} '${src}': ${e.message}\n`);
        estado = 1;
      }
    }
    return estado;
  }

  def('cp', 'Archivos', 'copia archivos y directorios', 'cp [OPCIÓN]... ORIGEN... DESTINO', [
    ['-r, -R', 'copia directorios con todo su contenido'],
    ['-n', 'no sobrescribe archivos existentes'],
    ['-v', 'explica lo que se hace'],
  ], (ctx) => copiarOMover(ctx, false));

  def('mv', 'Archivos', 'mueve o renombra archivos y directorios', 'mv [OPCIÓN]... ORIGEN... DESTINO', [
    ['-n', 'no sobrescribe archivos existentes'],
    ['-v', 'explica lo que se hace'],
  ], (ctx) => copiarOMover(ctx, true));

  def('rm', 'Archivos', 'borra archivos o directorios (¡no hay papelera!)', 'rm [OPCIÓN]... FICHERO...', [
    ['-r, -R', 'borra directorios y todo su contenido'],
    ['-f', 'no avisa si el archivo no existe'],
    ['-v', 'explica lo que se hace'],
    ['', 'ATENCIÓN: en carpetas montadas (/mnt) se borran los archivos reales del Chromebook.'],
  ], async (ctx) => {
    const { o, resto, error } = opciones(ctx.args, 'rRfvd', '', { recursive: 'r', force: 'f', verbose: 'v', dir: 'd' });
    if (error) return fallo(ctx, error);
    if (!resto.length) {
      if (o.f) return 0;
      return fallo(ctx, 'falta un operando');
    }
    let estado = 0;
    for (const t of resto) {
      const p = ctx.resolver(t);
      if (p === '/') {
        ctx.err("rm: es peligroso operar recursivamente sobre '/'\n");
        estado = 1;
        continue;
      }
      if (/(^|\/)\.\.?$/.test(t)) {
        ctx.err(`rm: no se permite borrar los directorios '.' o '..': se omite '${t}'\n`);
        estado = 1;
        continue;
      }
      const s = await ctx.fs.stat(p);
      if (!s) {
        if (!o.f) {
          ctx.err(`rm: no se puede borrar '${t}': No existe el archivo o el directorio\n`);
          estado = 1;
        }
        continue;
      }
      if (s.type === 'dir' && !(o.r || o.R)) {
        if (o.d) {
          const hijos = await ctx.fs.listar(p);
          if (hijos.length) {
            ctx.err(`rm: no se puede borrar '${t}': El directorio no está vacío\n`);
            estado = 1;
            continue;
          }
        } else {
          ctx.err(`rm: no se puede borrar '${t}': Es un directorio\n`);
          estado = 1;
          continue;
        }
      }
      try {
        await ctx.fs.borrar(p, true);
        if (o.v) ctx.out(`se ha borrado '${t}'\n`);
      } catch (e) {
        ctx.err(`rm: no se puede borrar '${t}': ${e.message}\n`);
        estado = 1;
      }
    }
    return estado;
  });

  def('rmdir', 'Archivos', 'borra directorios vacíos', 'rmdir DIRECTORIO...', [], async (ctx) => {
    const { resto, error } = opciones(ctx.args, 'p');
    if (error) return fallo(ctx, error);
    if (!resto.length) return fallo(ctx, 'falta un operando');
    let estado = 0;
    for (const t of resto) {
      const p = ctx.resolver(t);
      const s = await ctx.fs.stat(p);
      let msg = null;
      if (!s) msg = 'No existe el archivo o el directorio';
      else if (s.type !== 'dir') msg = 'No es un directorio';
      else if ((await ctx.fs.listar(p)).length) msg = 'El directorio no está vacío';
      if (!msg) {
        try {
          await ctx.fs.borrar(p, false);
        } catch (e) {
          msg = e.message;
        }
      }
      if (msg) {
        ctx.err(`rmdir: fallo al borrar '${t}': ${msg}\n`);
        estado = 1;
      }
    }
    return estado;
  });

  def('stat', 'Archivos', 'muestra información de un archivo', 'stat FICHERO...', [], async (ctx) => {
    if (!ctx.args.length) return fallo(ctx, 'falta un operando');
    let estado = 0;
    for (const t of ctx.args) {
      const p = ctx.resolver(t);
      const s = await ctx.fs.stat(p);
      if (!s) {
        ctx.err(`stat: no se puede efectuar 'stat' sobre '${t}': No existe el archivo o el directorio\n`);
        estado = 1;
        continue;
      }
      const montaje = p.startsWith('/mnt/') && ctx.fs.montajes.has(ruta.partes(p)[1]);
      ctx.out(`  Fichero: ${t}\n`);
      ctx.out(`   Tamaño: ${String(s.size).padEnd(12)} Tipo: ${s.type === 'dir' ? 'directorio' : s.size ? 'fichero regular' : 'fichero regular vacío'}\n`);
      ctx.out(`     Ruta: ${p}\n`);
      ctx.out(`Ubicación: ${montaje ? 'carpeta real del Chromebook' : 'almacenamiento interno del terminal'}\n`);
      ctx.out(`Modificac: ${fechaLarga(s.mtime)}\n`);
    }
    return estado;
  });

  async function tamanoTotal(ctx, p) {
    const s = await ctx.fs.stat(p);
    if (!s) return 0;
    if (s.type === 'file') return s.size;
    let t = 0;
    for (const e of await ctx.fs.listar(p)) {
      if (ctx.interrumpido()) break;
      t += e.type === 'dir' ? await tamanoTotal(ctx, ruta.unir(p, e.name)) : e.size;
    }
    return t;
  }

  def('du', 'Archivos', 'muestra cuánto ocupan los directorios', 'du [-s] [-h] [-a] [FICHERO]...', [
    ['-s', 'solo el total de cada argumento'],
    ['-h', 'tamaños legibles (K, M, G)'],
    ['-a', 'muestra también los archivos'],
  ], async (ctx) => {
    const { o, resto, error } = opciones(ctx.args, 'sha', '', { summarize: 's', 'human-readable': 'h', all: 'a' });
    if (error) return fallo(ctx, error);
    const fmt = (n) => (o.h ? humano(n) : String(Math.ceil(n / 1024)));
    const recorrer = async (p, mostrar) => {
      const s = await ctx.fs.stat(p);
      if (s.type === 'file') {
        if (o.a) ctx.out(`${fmt(s.size)}\t${mostrar}\n`);
        return s.size;
      }
      let t = 0;
      for (const e of await ctx.fs.listar(p)) {
        if (ctx.interrumpido()) break;
        t += await recorrer(ruta.unir(p, e.name), `${mostrar}/${e.name}`);
      }
      ctx.out(`${fmt(t)}\t${mostrar}\n`);
      return t;
    };
    let estado = 0;
    for (const t of resto.length ? resto : ['.']) {
      const p = ctx.resolver(t);
      if (!(await ctx.fs.existe(p))) {
        ctx.err(`du: no se puede acceder a '${t}': No existe el archivo o el directorio\n`);
        estado = 1;
        continue;
      }
      if (o.s) ctx.out(`${fmt(await tamanoTotal(ctx, p))}\t${t}\n`);
      else await recorrer(p, t);
    }
    return estado;
  });

  def('df', 'Archivos', 'muestra el espacio usado y disponible', 'df [-h]', [['-h', 'tamaños legibles']], async (ctx) => {
    const { o, error } = opciones(ctx.args, 'h');
    if (error) return fallo(ctx, error);
    const { usado, cuota } = await ctx.fs.uso();
    const fmt = (n) => (n == null ? '-' : o.h ? humano(n) : String(Math.ceil(n / 1024)));
    const filas = [['S.ficheros', o.h ? 'Tamaño' : 'bloques de 1K', 'Usados', 'Disp', 'Uso%', 'Montado en']];
    const total = cuota && cuota.quota;
    const pct = total ? Math.max(1, Math.round((usado / total) * 100)) + '%' : '-';
    filas.push(['terminal', fmt(total), fmt(usado), fmt(total ? total - usado : null), pct, '/']);
    for (const [nombre, m] of ctx.fs.montajes) filas.push([m.raiz.name, '-', '-', '-', '-', '/mnt/' + nombre]);
    const anchos = filas[0].map((_, i) => Math.max(...filas.map((f) => f[i].length)));
    for (const f of filas) ctx.out(f.map((c, i) => (i === 0 || i === 5 ? c.padEnd(anchos[i]) : c.padStart(anchos[i]))).join(' ').trimEnd() + '\n');
  });

  def('chmod', 'Archivos', 'cambia permisos (aquí no tiene efecto: no hay permisos)', 'chmod MODO FICHERO...', [], async (ctx) => {
    if (ctx.args.length < 2) return fallo(ctx, 'falta un operando');
    for (const t of ctx.args.slice(1)) {
      if (!(await ctx.fs.existe(ctx.resolver(t)))) {
        ctx.err(`chmod: no se puede acceder a '${t}': No existe el archivo o el directorio\n`);
        return 1;
      }
    }
    return 0;
  });

  def('find', 'Archivos', 'busca archivos por nombre o tipo', 'find [RUTA]... [-name PATRÓN] [-iname PATRÓN] [-type f|d] [-maxdepth N]', [
    ['-name PATRÓN', 'nombre que coincide con el patrón (usa comillas: -name "*.txt")'],
    ['-iname PATRÓN', 'igual pero sin distinguir mayúsculas'],
    ['-type f', 'solo archivos;  -type d: solo directorios'],
    ['-maxdepth N', 'no baja más de N niveles'],
    ['-mindepth N', 'ignora los primeros N niveles'],
  ], async (ctx) => {
    const args = ctx.args.slice();
    const rutas = [];
    while (args.length && !args[0].startsWith('-')) rutas.push(args.shift());
    const filtros = [];
    let maxP = Infinity;
    let minP = 0;
    while (args.length) {
      const a = args.shift();
      const v = args.shift();
      if (v === undefined) return fallo(ctx, `falta el argumento de «${a}»`);
      if (a === '-name' || a === '-iname') {
        const re = TC.globARegex(v);
        const ri = new RegExp(re.source, a === '-iname' ? 'i' : '');
        filtros.push((e) => ri.test(e.name));
      } else if (a === '-type') {
        if (v !== 'f' && v !== 'd') return fallo(ctx, `tipo desconocido «${v}»`);
        filtros.push((e) => (v === 'd' ? e.type === 'dir' : e.type === 'file'));
      } else if (a === '-maxdepth') maxP = parseInt(v, 10);
      else if (a === '-mindepth') minP = parseInt(v, 10);
      else return fallo(ctx, `predicado desconocido «${a}»`);
    }
    let estado = 0;
    const visitar = async (p, mostrar, e, prof) => {
      if (ctx.interrumpido()) return;
      if (prof >= minP && filtros.every((f) => f(e))) ctx.out(mostrar + '\n');
      if (e.type === 'dir' && prof < maxP) {
        let lista;
        try {
          lista = await ctx.fs.listar(p);
        } catch (err) {
          ctx.err(`find: '${mostrar}': ${err.message}\n`);
          estado = 1;
          return;
        }
        for (const h of lista) {
          await visitar(ruta.unir(p, h.name), mostrar.endsWith('/') ? mostrar + h.name : `${mostrar}/${h.name}`, h, prof + 1);
        }
      }
    };
    for (const r of rutas.length ? rutas : ['.']) {
      const p = ctx.resolver(r);
      const s = await ctx.fs.stat(p);
      if (!s) {
        ctx.err(`find: '${r}': No existe el archivo o el directorio\n`);
        estado = 1;
        continue;
      }
      await visitar(p, r, Object.assign({ name: ruta.basename(p) }, s), 0);
    }
    return estado;
  });

  def('file', 'Archivos', 'indica qué tipo de archivo es', 'file FICHERO...', [], async (ctx) => {
    if (!ctx.args.length) return fallo(ctx, 'falta un operando');
    const firmas = [
      [[0x89, 0x50, 0x4e, 0x47], 'imagen PNG'],
      [[0xff, 0xd8, 0xff], 'imagen JPEG'],
      [[0x47, 0x49, 0x46, 0x38], 'imagen GIF'],
      [[0x25, 0x50, 0x44, 0x46], 'documento PDF'],
      [[0x50, 0x4b, 0x03, 0x04], 'archivo comprimido ZIP (o documento de Office)'],
      [[0x52, 0x49, 0x46, 0x46], 'archivo RIFF (WAV, WEBP o AVI)'],
      [[0x49, 0x44, 0x33], 'audio MP3'],
      [[0x1f, 0x8b], 'archivo comprimido gzip'],
    ];
    let estado = 0;
    for (const t of ctx.args) {
      const p = ctx.resolver(t);
      const s = await ctx.fs.stat(p);
      let tipo;
      if (!s) {
        tipo = 'no se puede abrir (No existe el archivo o el directorio)';
        estado = 1;
      } else if (s.type === 'dir') tipo = 'directorio';
      else if (!s.size) tipo = 'vacío';
      else {
        const b = await ctx.fs.leer(p);
        const f = firmas.find(([m]) => m.every((x, i) => b[i] === x));
        if (f) tipo = f[1];
        else if (b.slice(0, 8000).includes(0)) tipo = 'datos binarios';
        else {
          let ascii = true;
          for (let i = 0; i < Math.min(b.length, 8000); i++) if (b[i] > 127) ascii = false;
          const txt = TC.texto.decodificar(b.slice(0, 200));
          if (txt.startsWith('#!')) tipo = 'script de shell, texto ' + (ascii ? 'ASCII' : 'UTF-8');
          else tipo = ascii ? 'texto ASCII' : 'texto Unicode UTF-8';
        }
      }
      ctx.out(`${t}: ${tipo}\n`);
    }
    return estado;
  });

  // =====================================================================
  // LEER ARCHIVOS
  // =====================================================================
  def('cat', 'Leer', 'muestra el contenido de archivos', 'cat [-n] [FICHERO]...', [['-n', 'numera las líneas']], async (ctx) => {
    const { o, resto, error } = opciones(ctx.args, 'nAbE');
    if (error) return fallo(ctx, error);
    let estado = 0;
    let num = 1;
    for (const a of resto.length ? resto : ['-']) {
      let texto;
      if (a === '-') texto = ctx.entrada || '';
      else {
        const p = ctx.resolver(a);
        const s = await ctx.fs.stat(p);
        if (!s) {
          ctx.err(`cat: ${a}: No existe el archivo o el directorio\n`);
          estado = 1;
          continue;
        }
        if (s.type === 'dir') {
          ctx.err(`cat: ${a}: Es un directorio\n`);
          estado = 1;
          continue;
        }
        texto = await ctx.fs.leerTexto(p);
      }
      if (o.n) {
        const ls = texto.split('\n');
        const fin = ls[ls.length - 1] === '' ? ls.pop() : null;
        texto = ls.map((l) => `${String(num++).padStart(6)}\t${l}`).join('\n') + (fin !== null ? '\n' : '');
      }
      ctx.out(texto);
    }
    return estado;
  });

  async function paginar(ctx) {
    const { fuentes, estado } = await leerFuentes(ctx, ctx.args.filter((a) => !a.startsWith('-') || a === '-'));
    if (!fuentes.length) return estado;
    for (const f of fuentes) {
      if (f.ruta && (await ctx.fs.esDir(f.ruta))) {
        ctx.err(`${ctx.nombre}: ${f.nombre} es un directorio\n`);
        return 1;
      }
    }
    if (!ctx.esTTY) {
      for (const f of fuentes) ctx.out(f.texto);
      return estado;
    }
    for (const f of fuentes) await TC.paginador(ctx.term, f.texto, f.ruta ? f.nombre : '');
    return estado;
  }

  def('less', 'Leer', 'muestra un archivo página a página', 'less FICHERO', [
    ['Flechas / Re Pág / Av Pág', 'moverse'],
    ['Espacio / b', 'página siguiente / anterior'],
    ['g / G', 'principio / final'],
    ['/texto', 'buscar; n: siguiente coincidencia'],
    ['q', 'salir'],
  ], paginar);
  def('more', 'Leer', 'igual que less', 'more FICHERO', [], paginar);

  function headTail(esHead) {
    return async (ctx) => {
      const args = ctx.args.map((a) => (/^-\d+$/.test(a) ? '-n' + a.slice(1) : a));
      const { o, resto, error } = opciones(args, 'qv', 'nc', { lines: 'n', bytes: 'c' });
      if (error) return fallo(ctx, error);
      const nStr = o.n !== undefined ? String(o.n) : '10';
      const desde = !esHead && nStr.startsWith('+');
      const n = parseInt(nStr.replace(/^[+-]/, ''), 10);
      if (isNaN(n)) return fallo(ctx, `número de líneas no válido: «${nStr}»`);
      const { fuentes, estado } = await leerFuentes(ctx, resto);
      fuentes.forEach((f, i) => {
        if (fuentes.length > 1) ctx.out(`${i ? '\n' : ''}==> ${f.nombre} <==\n`);
        if (o.c !== undefined) {
          const c = parseInt(o.c, 10);
          ctx.out(esHead ? f.texto.slice(0, c) : f.texto.slice(-c));
          return;
        }
        const ls = lineas(f.texto);
        const sel = esHead ? ls.slice(0, n) : desde ? ls.slice(Math.max(0, n - 1)) : n === 0 ? [] : ls.slice(-n);
        ctx.out(unirLineas(sel));
      });
      return estado;
    };
  }

  def('head', 'Leer', 'muestra las primeras líneas', 'head [-n N] [FICHERO]...', [['-n N, -N', 'muestra las N primeras líneas (10 por defecto)']], headTail(true));
  def('tail', 'Leer', 'muestra las últimas líneas', 'tail [-n N] [FICHERO]...', [
    ['-n N, -N', 'muestra las N últimas líneas (10 por defecto)'],
    ['-n +N', 'muestra desde la línea N hasta el final'],
  ], headTail(false));

  def('wc', 'Leer', 'cuenta líneas, palabras y bytes', 'wc [-l] [-w] [-c] [-m] [FICHERO]...', [
    ['-l', 'líneas'],
    ['-w', 'palabras'],
    ['-c', 'bytes'],
    ['-m', 'caracteres'],
  ], async (ctx) => {
    const { o, resto, error } = opciones(ctx.args, 'lwcm', '', { lines: 'l', words: 'w', bytes: 'c', chars: 'm' });
    if (error) return fallo(ctx, error);
    const todos = !o.l && !o.w && !o.c && !o.m;
    const { fuentes, estado } = await leerFuentes(ctx, resto);
    const filas = fuentes.map((f) => {
      const v = [];
      if (todos || o.l) v.push((f.texto.match(/\n/g) || []).length);
      if (todos || o.w) v.push(f.texto.split(/\s+/).filter(Boolean).length);
      if (o.m) v.push([...f.texto].length);
      if (todos || o.c) v.push(TC.texto.codificar(f.texto).length);
      return { v, nombre: resto.length ? f.nombre : '' };
    });
    if (filas.length > 1) filas.push({ v: filas[0].v.map((_, i) => filas.reduce((t, f) => t + f.v[i], 0)), nombre: 'total' });
    const ancho = filas.length === 1 && !resto.length ? 1 : Math.max(...filas.flatMap((f) => f.v.map((x) => String(x).length)));
    for (const f of filas) ctx.out(f.v.map((x) => String(x).padStart(ancho)).join(' ') + (f.nombre ? ' ' + f.nombre : '') + '\n');
    return estado;
  });

  // =====================================================================
  // TEXTO
  // =====================================================================
  def('grep', 'Texto', 'busca líneas que contienen un texto o patrón', 'grep [OPCIÓN]... PATRÓN [FICHERO]...', [
    ['-i', 'no distingue mayúsculas y minúsculas'],
    ['-v', 'muestra las líneas que NO coinciden'],
    ['-n', 'muestra el número de línea'],
    ['-c', 'solo cuenta las líneas que coinciden'],
    ['-l', 'solo muestra los nombres de archivo con coincidencias'],
    ['-r', 'busca dentro de directorios recursivamente'],
    ['-w', 'solo palabras completas'],
    ['-o', 'muestra solo la parte que coincide'],
    ['-E', 'expresiones regulares extendidas'],
    ['-F', 'busca el texto tal cual (sin expresiones regulares)'],
    ['-h / -H', 'oculta / muestra el nombre del archivo'],
    ['-q', 'no muestra nada, solo el código de salida'],
  ], async (ctx) => {
    const { o, resto, error } = opciones(ctx.args, 'ivnclrRwoEFhHsq', 'e', {
      'ignore-case': 'i', 'invert-match': 'v', 'line-number': 'n', count: 'c', 'files-with-matches': 'l', recursive: 'r', 'word-regexp': 'w', 'only-matching': 'o',
    });
    if (error) {
      fallo(ctx, error);
      return 2;
    }
    let patron = o.e;
    if (patron === undefined) {
      if (!resto.length) {
        ctx.err('Modo de empleo: grep [OPCIÓN]... PATRÓN [FICHERO]...\nPrueba «grep --help» para más información.\n');
        return 2;
      }
      patron = resto.shift();
    }
    let src = o.F ? escaparRe(patron) : o.E ? patron : breAJs(patron);
    if (o.w) src = `\\b(?:${src})\\b`;
    let re;
    try {
      re = new RegExp(src, 'g' + (o.i ? 'i' : ''));
    } catch (e) {
      ctx.err('grep: expresión regular no válida\n');
      return 2;
    }
    const recursivo = o.r || o.R;
    const archivos = resto.length ? resto : recursivo ? ['.'] : ['-'];
    let estado = 1;
    let errores = false;
    const objetivos = [];
    const recoger = async (p, mostrar) => {
      for (const e of await ctx.fs.listar(p)) {
        const hp = ruta.unir(p, e.name);
        const hm = mostrar === '.' && !resto.length ? e.name : `${mostrar.replace(/\/$/, '')}/${e.name}`;
        if (e.type === 'dir') await recoger(hp, hm);
        else objetivos.push({ nombre: hm, ruta: hp });
      }
    };
    for (const a of archivos) {
      if (a === '-') {
        objetivos.push({ nombre: '(entrada estándar)', texto: ctx.entrada || '' });
        continue;
      }
      const p = ctx.resolver(a);
      const s = await ctx.fs.stat(p);
      if (!s) {
        if (!o.s) ctx.err(`grep: ${a}: No existe el archivo o el directorio\n`);
        errores = true;
        continue;
      }
      if (s.type === 'dir') {
        if (recursivo) await recoger(p, a);
        else {
          if (!o.s) ctx.err(`grep: ${a}: Es un directorio\n`);
          errores = true;
        }
        continue;
      }
      objetivos.push({ nombre: a, ruta: p });
    }
    const conNombre = o.H || (!o.h && (objetivos.length > 1 || recursivo));
    const tty = ctx.esTTY;
    const resaltar = (l) => (tty && !o.v ? l.replace(re, (m) => (m ? COLOR.rojo + m + COLOR.fin : m)) : l);
    for (const obj of objetivos) {
      if (ctx.interrumpido()) break;
      let texto = obj.texto;
      if (texto === undefined) {
        try {
          texto = await ctx.fs.leerTexto(obj.ruta);
        } catch (e) {
          ctx.err(`grep: ${obj.nombre}: ${e.message}\n`);
          errores = true;
          continue;
        }
      }
      const binario = texto.includes('\0');
      const pre = conNombre ? (tty ? COLOR.magenta + obj.nombre + COLOR.cian + ':' + COLOR.fin : obj.nombre + ':') : '';
      let cuenta = 0;
      const ls = lineas(texto);
      for (let i = 0; i < ls.length; i++) {
        re.lastIndex = 0;
        const coincide = re.test(ls[i]) !== !!o.v;
        if (!coincide) continue;
        cuenta++;
        estado = 0;
        if (o.q) return 0;
        if (o.l || o.c) {
          if (o.l) break;
          continue;
        }
        if (binario) {
          ctx.out(`grep: ${obj.nombre}: coincidencia en fichero binario\n`);
          break;
        }
        const num = o.n ? (tty ? COLOR.verde + (i + 1) + COLOR.cian + ':' + COLOR.fin : i + 1 + ':') : '';
        if (o.o && !o.v) {
          re.lastIndex = 0;
          for (const m of ls[i].matchAll(re)) if (m[0]) ctx.out(pre + num + (tty ? COLOR.rojo + m[0] + COLOR.fin : m[0]) + '\n');
        } else ctx.out(pre + num + resaltar(ls[i]) + '\n');
      }
      if (o.l && cuenta) ctx.out((tty ? COLOR.magenta + obj.nombre + COLOR.fin : obj.nombre) + '\n');
      if (o.c) ctx.out(pre + cuenta + '\n');
    }
    return errores && estado !== 0 ? 2 : estado;
  });

  def('sort', 'Texto', 'ordena líneas', 'sort [OPCIÓN]... [FICHERO]...', [
    ['-r', 'orden inverso'],
    ['-n', 'orden numérico'],
    ['-u', 'quita las líneas repetidas'],
    ['-f', 'no distingue mayúsculas'],
    ['-k N', 'ordena por la columna N'],
    ['-t SEP', 'separador de columnas (con -k)'],
  ], async (ctx) => {
    const { o, resto, error } = opciones(ctx.args, 'rnuf', 'kt', { reverse: 'r', 'numeric-sort': 'n', unique: 'u', 'ignore-case': 'f' });
    if (error) return fallo(ctx, error);
    const { fuentes, estado } = await leerFuentes(ctx, resto);
    let ls = fuentes.flatMap((f) => lineas(f.texto));
    const k = o.k ? parseInt(o.k, 10) : 0;
    const clave = (l) => {
      if (!k) return l;
      const campos = o.t ? l.split(o.t) : l.trim().split(/\s+/);
      return campos.slice(k - 1).join(o.t || ' ');
    };
    const comparar = (a, b) => {
      const ka = clave(a);
      const kb = clave(b);
      if (o.n) {
        const d = (parseFloat(ka) || 0) - (parseFloat(kb) || 0);
        if (d) return d;
        return 0;
      }
      return ka.localeCompare(kb, 'es', { sensitivity: o.f ? 'base' : 'variant' });
    };
    ls.sort(comparar);
    if (o.u) ls = ls.filter((l, i) => i === 0 || comparar(ls[i - 1], l) !== 0);
    if (o.r) ls.reverse();
    ctx.out(unirLineas(ls));
    return estado;
  });

  def('uniq', 'Texto', 'elimina líneas repetidas consecutivas', 'uniq [-c] [-d] [-u] [-i] [FICHERO]', [
    ['-c', 'antepone el número de repeticiones'],
    ['-d', 'solo las líneas repetidas'],
    ['-u', 'solo las líneas no repetidas'],
    ['-i', 'no distingue mayúsculas'],
  ], async (ctx) => {
    const { o, resto, error } = opciones(ctx.args, 'cdui', '', { count: 'c', repeated: 'd', unique: 'u', 'ignore-case': 'i' });
    if (error) return fallo(ctx, error);
    const { fuentes, estado } = await leerFuentes(ctx, resto.slice(0, 1));
    const ls = fuentes.length ? lineas(fuentes[0].texto) : [];
    const igual = (a, b) => (o.i ? a.toLowerCase() === b.toLowerCase() : a === b);
    const grupos = [];
    for (const l of ls) {
      const g = grupos[grupos.length - 1];
      if (g && igual(g.l, l)) g.n++;
      else grupos.push({ l, n: 1 });
    }
    let out = '';
    for (const g of grupos) {
      if (o.d && g.n < 2) continue;
      if (o.u && g.n > 1) continue;
      out += (o.c ? String(g.n).padStart(7) + ' ' : '') + g.l + '\n';
    }
    ctx.out(out);
    return estado;
  });

  function rangos(lista) {
    const partes = lista.split(',').map((p) => {
      const m = /^(\d*)(-?)(\d*)$/.exec(p);
      if (!m || (!m[1] && !m[3])) return null;
      const a = m[1] ? +m[1] : 1;
      const b = m[2] ? (m[3] ? +m[3] : Infinity) : a;
      return [a, b];
    });
    if (partes.some((p) => !p)) return null;
    return (n) => partes.some(([a, b]) => n >= a && n <= b);
  }

  def('cut', 'Texto', 'extrae columnas o caracteres de cada línea', 'cut -d SEP -f CAMPOS [FICHERO]...  |  cut -c POSICIONES [FICHERO]...', [
    ['-d SEP', 'separador de campos (tabulador por defecto)'],
    ['-f LISTA', 'campos a mostrar, p. ej. 1,3 o 2-4'],
    ['-c LISTA', 'caracteres a mostrar, p. ej. 1-5'],
  ], async (ctx) => {
    const { o, resto, error } = opciones(ctx.args, 's', 'dfc', { delimiter: 'd', fields: 'f', characters: 'c' });
    if (error) return fallo(ctx, error);
    if (!o.f && !o.c) return fallo(ctx, 'debes indicar una lista de campos (-f) o de caracteres (-c)');
    const sel = rangos(o.f || o.c);
    if (!sel) return fallo(ctx, 'lista de campos no válida');
    const sep = o.d !== undefined ? o.d : '\t';
    const { fuentes, estado } = await leerFuentes(ctx, resto);
    let out = '';
    for (const f of fuentes) {
      for (const l of lineas(f.texto)) {
        if (o.c) out += [...l].filter((_, i) => sel(i + 1)).join('') + '\n';
        else if (!l.includes(sep)) {
          if (!o.s) out += l + '\n';
        } else out += l.split(sep).filter((_, i) => sel(i + 1)).join(sep) + '\n';
      }
    }
    ctx.out(out);
    return estado;
  });

  function expandirConjunto(s) {
    s = s
      .replace(/\[:upper:\]/g, 'A-Z')
      .replace(/\[:lower:\]/g, 'a-z')
      .replace(/\[:digit:\]/g, '0-9')
      .replace(/\[:alpha:\]/g, 'a-zA-Z')
      .replace(/\[:alnum:\]/g, 'a-zA-Z0-9')
      .replace(/\[:space:\]/g, ' \\t\\n');
    const chars = [];
    const crudos = [];
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\\' && i + 1 < s.length) {
        const m = { n: '\n', t: '\t', r: '\r', '\\': '\\' }[s[i + 1]];
        crudos.push(m !== undefined ? m : s[i + 1]);
        i++;
      } else crudos.push(s[i]);
    }
    for (let i = 0; i < crudos.length; i++) {
      if (crudos[i + 1] === '-' && i + 2 < crudos.length) {
        const a = crudos[i].codePointAt(0);
        const b = crudos[i + 2].codePointAt(0);
        for (let c = a; c <= b; c++) chars.push(String.fromCodePoint(c));
        i += 2;
      } else chars.push(crudos[i]);
    }
    return chars;
  }

  def('tr', 'Texto', 'cambia o borra caracteres', 'tr [-d] [-s] CONJUNTO1 [CONJUNTO2]', [
    ['', 'Ejemplo: echo hola | tr a-z A-Z   →  HOLA'],
    ['-d', 'borra los caracteres del CONJUNTO1'],
    ['-s', 'junta caracteres repetidos en uno'],
  ], async (ctx) => {
    const { o, resto, error } = opciones(ctx.args, 'ds', '', { delete: 'd', 'squeeze-repeats': 's' });
    if (error) return fallo(ctx, error);
    if (!resto.length || (!o.d && !o.s && resto.length < 2)) return fallo(ctx, 'falta un operando');
    const s1 = expandirConjunto(resto[0]);
    const s2 = resto[1] !== undefined ? expandirConjunto(resto[1]) : [];
    const mapa = new Map();
    if (!o.d) s1.forEach((c, i) => mapa.set(c, s2.length ? s2[Math.min(i, s2.length - 1)] : c));
    const borrar = new Set(o.d ? s1 : []);
    const juntar = new Set(o.s ? (s2.length ? s2 : s1) : []);
    let out = '';
    let previo = null;
    for (const c of ctx.entrada || '') {
      if (borrar.has(c)) continue;
      const r = mapa.has(c) ? mapa.get(c) : c;
      if (juntar.has(r) && r === previo) continue;
      out += r;
      previo = r;
    }
    ctx.out(out);
  });

  // ---------- sed ----------
  function analizarSed(script, extendida) {
    const cmds = [];
    let i = 0;
    const leerHasta = (delim) => {
      let s = '';
      while (i < script.length && script[i] !== delim) {
        if (script[i] === '\\' && i + 1 < script.length) {
          if (script[i + 1] === delim) s += delim;
          else s += script[i] + script[i + 1];
          i += 2;
          continue;
        }
        s += script[i++];
      }
      if (script[i] !== delim) throw new Error('orden «s» sin terminar');
      i++;
      return s;
    };
    const aRegex = (s, flags) => new RegExp(extendida ? s : breAJs(s), flags);
    const leerDir = () => {
      if (/\d/.test(script[i])) {
        let n = '';
        while (/\d/.test(script[i])) n += script[i++];
        return { linea: +n };
      }
      if (script[i] === '$') {
        i++;
        return { ultima: true };
      }
      if (script[i] === '/') {
        i++;
        return { re: aRegex(leerHasta('/'), '') };
      }
      return null;
    };
    while (i < script.length) {
      while (i < script.length && /[\s;]/.test(script[i])) i++;
      if (i >= script.length) break;
      const cmd = { d1: leerDir(), d2: null };
      if (cmd.d1 && script[i] === ',') {
        i++;
        cmd.d2 = leerDir();
        if (!cmd.d2) throw new Error('dirección no válida');
      }
      while (script[i] === ' ') i++;
      const c = script[i++];
      cmd.c = c;
      if (c === 's') {
        const delim = script[i++];
        const patron = leerHasta(delim);
        const reemplazo = leerHasta(delim);
        let flags = '';
        while (i < script.length && !/[;\s}]/.test(script[i])) flags += script[i++];
        cmd.global = flags.includes('g');
        cmd.imprimir = flags.includes('p');
        cmd.re = aRegex(patron, 'g' + (/[iI]/.test(flags) ? 'i' : ''));
        cmd.reemplazo = reemplazo;
      } else if (!'dpq='.includes(c)) throw new Error(`orden desconocida: «${c}»`);
      cmds.push(cmd);
    }
    return cmds;
  }

  function ejecutarSed(cmds, texto, soloP) {
    const ls = lineas(texto);
    let out = '';
    const enRango = cmds.map(() => false);
    const casa = (d, l, n, ultima) => (d.linea ? n === d.linea : d.ultima ? ultima : (d.re.lastIndex = 0, d.re.test(l)));
    for (let n = 1; n <= ls.length; n++) {
      let l = ls[n - 1];
      const ultima = n === ls.length;
      let borrada = false;
      let salir = false;
      for (let k = 0; k < cmds.length; k++) {
        const c = cmds[k];
        let aplica = true;
        if (c.d1 && !c.d2) aplica = casa(c.d1, l, n, ultima);
        else if (c.d1 && c.d2) {
          if (!enRango[k]) {
            if (casa(c.d1, l, n, ultima)) {
              enRango[k] = true;
              if (c.d2.linea && c.d2.linea <= n) enRango[k] = false;
            } else aplica = false;
          } else if (casa(c.d2, l, n, ultima)) enRango[k] = false;
        }
        if (!aplica) continue;
        if (c.c === 'd') {
          borrada = true;
          break;
        }
        if (c.c === 'p') out += l + '\n';
        if (c.c === '=') out += n + '\n';
        if (c.c === 'q') {
          salir = true;
          break;
        }
        if (c.c === 's') {
          let hecho = false;
          let contador = 0;
          c.re.lastIndex = 0;
          l = l.replace(c.re, (...m) => {
            if (!c.global && contador++ > 0) return m[0];
            hecho = true;
            return c.reemplazo.replace(/\\(\d)|\\n|\\t|\\&|\\\\|&/g, (t, d) => {
              if (d !== undefined) return m[+d] || '';
              if (t === '&') return m[0];
              return { '\\n': '\n', '\\t': '\t', '\\&': '&', '\\\\': '\\' }[t];
            });
          });
          if (hecho && c.imprimir) out += l + '\n';
        }
      }
      if (!borrada && !soloP) out += l + '\n';
      if (salir) break;
    }
    return out;
  }

  def('sed', 'Texto', 'edita texto con órdenes (buscar y reemplazar)', "sed [-n] [-i] [-E] 'ORDEN' [FICHERO]...", [
    ["'s/viejo/nuevo/'", 'reemplaza la primera coincidencia de cada línea (añade g para todas)'],
    ["'3d'  '/patrón/d'", 'borra la línea 3 / las líneas que contienen el patrón'],
    ["-n '5,10p'", 'muestra solo las líneas 5 a 10'],
    ['-i', 'modifica el archivo directamente'],
    ['-E', 'expresiones regulares extendidas'],
    ['-e ORDEN', 'añade una orden (se pueden poner varias)'],
  ], async (ctx) => {
    const args = [];
    const scripts = [];
    for (let i = 0; i < ctx.args.length; i++) {
      if (ctx.args[i] === '-e') {
        scripts.push(ctx.args[++i] || '');
      } else args.push(ctx.args[i]);
    }
    const { o, resto, error } = opciones(args, 'niEr', '', { quiet: 'n', 'in-place': 'i', 'regexp-extended': 'E' });
    if (error) return fallo(ctx, error);
    if (!scripts.length) {
      if (!resto.length) return fallo(ctx, 'no se ha indicado ninguna orden');
      scripts.push(resto.shift());
    }
    let cmds;
    try {
      cmds = analizarSed(scripts.join('\n'), o.E || o.r);
    } catch (e) {
      ctx.err(`sed: -e expresión #1: ${e.message}\n`);
      return 1;
    }
    if (o.i) {
      if (!resto.length) return fallo(ctx, 'no se han indicado ficheros para -i');
      const { fuentes, estado } = await leerFuentes(ctx, resto);
      for (const f of fuentes) await ctx.fs.escribir(f.ruta, ejecutarSed(cmds, f.texto, o.n));
      return estado;
    }
    const { fuentes, estado } = await leerFuentes(ctx, resto);
    ctx.out(ejecutarSed(cmds, fuentes.map((f) => f.texto).join(''), o.n));
    return estado;
  });

  def('diff', 'Texto', 'compara dos archivos línea a línea', 'diff [-q] FICHERO1 FICHERO2', [
    ['-q', 'solo dice si son distintos'],
    ['< línea', 'está solo en el primer archivo'],
    ['> línea', 'está solo en el segundo archivo'],
  ], async (ctx) => {
    const { o, resto, error } = opciones(ctx.args, 'qi', '', { brief: 'q', 'ignore-case': 'i' });
    if (error) return fallo(ctx, error);
    if (resto.length !== 2) return fallo(ctx, resto.length < 2 ? `falta un operando tras '${resto[0] || 'diff'}'` : `operando extra '${resto[2]}'`);
    const { fuentes, estado } = await leerFuentes(ctx, resto);
    if (estado) return 2;
    const a = lineas(fuentes[0].texto);
    const b = lineas(fuentes[1].texto);
    const eq = o.i ? (x, y) => x.toLowerCase() === y.toLowerCase() : (x, y) => x === y;
    const n = a.length;
    const m = b.length;
    if (n * m > 25e6) {
      ctx.err('diff: los archivos son demasiado grandes para compararlos\n');
      return 2;
    }
    const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = eq(a[i], b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const ops = [];
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && eq(a[i], b[j])) {
        ops.push('=');
        i++;
        j++;
      } else if (j >= m || (i < n && dp[i + 1][j] >= dp[i][j + 1])) {
        ops.push('-');
        i++;
      } else {
        ops.push('+');
        j++;
      }
    }
    if (ops.every((x) => x === '=')) return 0;
    if (o.q) {
      ctx.out(`Los ficheros ${resto[0]} y ${resto[1]} son distintos\n`);
      return 1;
    }
    const tty = ctx.esTTY;
    const rango = (ini, len) => (len === 1 ? String(ini + 1) : `${ini + 1},${ini + len}`);
    i = 0;
    j = 0;
    let k = 0;
    while (k < ops.length) {
      if (ops[k] === '=') {
        i++;
        j++;
        k++;
        continue;
      }
      const i0 = i;
      const j0 = j;
      while (k < ops.length && ops[k] !== '=') {
        if (ops[k] === '-') i++;
        else j++;
        k++;
      }
      const del = i - i0;
      const ins = j - j0;
      const cab = del && ins ? `${rango(i0, del)}c${rango(j0, ins)}` : del ? `${rango(i0, del)}d${j0}` : `${i0}a${rango(j0, ins)}`;
      ctx.out((tty ? COLOR.cian + cab + COLOR.fin : cab) + '\n');
      for (let x = i0; x < i; x++) ctx.out((tty ? '\x1b[31m< ' + a[x] + COLOR.fin : '< ' + a[x]) + '\n');
      if (del && ins) ctx.out('---\n');
      for (let x = j0; x < j; x++) ctx.out((tty ? '\x1b[32m> ' + b[x] + COLOR.fin : '> ' + b[x]) + '\n');
    }
    return 1;
  });

  def('tee', 'Texto', 'copia la entrada a la pantalla y a archivos', 'tee [-a] FICHERO...', [['-a', 'añade al final en vez de sobrescribir']], async (ctx) => {
    const { o, resto, error } = opciones(ctx.args, 'a', '', { append: 'a' });
    if (error) return fallo(ctx, error);
    const texto = ctx.entrada || '';
    let estado = 0;
    for (const f of resto) {
      try {
        await ctx.fs.escribir(ctx.resolver(f), texto, !!o.a);
      } catch (e) {
        ctx.err(`tee: ${f}: ${e.message}\n`);
        estado = 1;
      }
    }
    ctx.out(texto);
    return estado;
  });

  def('rev', 'Texto', 'invierte los caracteres de cada línea', 'rev [FICHERO]...', [], async (ctx) => {
    const { fuentes, estado } = await leerFuentes(ctx, ctx.args);
    ctx.out(unirLineas(fuentes.flatMap((f) => lineas(f.texto)).map((l) => [...l].reverse().join(''))));
    return estado;
  });

  // =====================================================================
  // EDITOR
  // =====================================================================
  def('nano', 'Editor', 'editor de texto sencillo', 'nano [FICHERO]', [
    ['Ctrl+O / Ctrl+S', 'guardar'],
    ['Ctrl+X', 'salir'],
    ['Ctrl+F', 'buscar (Ctrl+W también, si el navegador lo permite)'],
    ['Ctrl+R', 'buscar y reemplazar'],
    ['Ctrl+K / Ctrl+U', 'cortar línea / pegar'],
    ['Ctrl+T', 'ir a una línea'],
    ['Ctrl+C', 'ver la posición del cursor'],
    ['Ctrl+Z', 'deshacer'],
    ['Ctrl+G', 'ayuda'],
  ], async (ctx) => {
    const archivos = ctx.args.filter((a) => !a.startsWith('-'));
    const nombre = archivos[0] || '';
    const p = nombre ? ctx.resolver(nombre) : null;
    if (p) {
      const s = await ctx.fs.stat(p);
      if (s && s.type === 'dir') {
        ctx.err(`nano: «${nombre}» es un directorio\n`);
        return 1;
      }
      if (!s) {
        const padre = await ctx.fs.stat(ruta.dirname(p));
        if (!padre || padre.type !== 'dir') {
          ctx.err(`nano: no existe el directorio de «${nombre}»\n`);
          return 1;
        }
      }
    }
    await TC.nano(ctx, p, nombre);
    return 0;
  });

  // =====================================================================
  // SISTEMA Y UTILIDADES
  // =====================================================================
  def('echo', 'Utilidades', 'escribe un texto', 'echo [-n] [-e] [TEXTO]...', [
    ['-n', 'no añade salto de línea al final'],
    ['-e', 'interpreta \\n (salto de línea) y \\t (tabulador)'],
  ], async (ctx) => {
    const args = ctx.args.slice();
    let n = false;
    let e = false;
    while (args.length && /^-[neE]+$/.test(args[0])) {
      const a = args.shift();
      if (a.includes('n')) n = true;
      if (a.includes('e')) e = true;
      if (a.includes('E')) e = false;
    }
    let s = args.join(' ');
    if (e) s = escapes(s);
    ctx.out(s + (n ? '' : '\n'));
  });

  function escapes(s) {
    return s.replace(/\\(n|t|r|\\|e|a|0[0-7]{0,3}|x[0-9a-fA-F]{1,2})/g, (m, c) => {
      if (c === 'n') return '\n';
      if (c === 't') return '\t';
      if (c === 'r') return '\r';
      if (c === '\\') return '\\';
      if (c === 'e') return '\x1b';
      if (c === 'a') return '';
      if (c[0] === 'x') return String.fromCharCode(parseInt(c.slice(1), 16));
      return String.fromCharCode(parseInt(c.slice(1) || '0', 8));
    });
  }

  def('printf', 'Utilidades', 'escribe un texto con formato', 'printf FORMATO [ARGUMENTO]...', [
    ['%s', 'texto'],
    ['%d', 'número entero'],
    ['%.2f', 'número con 2 decimales'],
    ['\\n', 'salto de línea'],
  ], async (ctx) => {
    if (!ctx.args.length) return fallo(ctx, 'modo de empleo: printf FORMATO [ARGUMENTOS]');
    const formato = escapes(ctx.args[0]);
    const args = ctx.args.slice(1);
    let out = '';
    let k = 0;
    do {
      let usados = 0;
      out += formato.replace(/%([-+ 0#]*)(\d*)(?:\.(\d+))?([sdifxXoc%])/g, (m, flags, ancho, prec, tipo) => {
        if (tipo === '%') return '%';
        const a = args[k++];
        usados++;
        let v;
        switch (tipo) {
          case 's':
            v = a === undefined ? '' : a;
            if (prec !== undefined) v = v.slice(0, +prec);
            break;
          case 'd':
          case 'i':
            v = String(Math.trunc(Number(a) || 0));
            break;
          case 'f':
            v = (Number(a) || 0).toFixed(prec !== undefined ? +prec : 6);
            break;
          case 'x':
            v = (Math.trunc(Number(a)) || 0).toString(16);
            break;
          case 'X':
            v = (Math.trunc(Number(a)) || 0).toString(16).toUpperCase();
            break;
          case 'o':
            v = (Math.trunc(Number(a)) || 0).toString(8);
            break;
          case 'c':
            v = (a || '')[0] || '';
            break;
        }
        if (flags.includes('+') && 'dif'.includes(tipo) && !v.startsWith('-')) v = '+' + v;
        if (ancho) v = flags.includes('-') ? v.padEnd(+ancho) : v.padStart(+ancho, flags.includes('0') && tipo !== 's' ? '0' : ' ');
        return v;
      });
      if (!usados) break;
    } while (k < args.length);
    ctx.out(out);
  });

  def('clear', 'Utilidades', 'limpia la pantalla (o pulsa Ctrl+L)', 'clear', [], async (ctx) => {
    ctx.term.limpiar();
  });

  def('history', 'Utilidades', 'muestra las órdenes escritas anteriormente', 'history [-c] [N]', [
    ['-c', 'borra el historial'],
    ['N', 'muestra solo las N últimas'],
    ['!N', 'repite la orden número N;  !! repite la última'],
  ], async (ctx) => {
    if (ctx.args[0] === '-c') {
      ctx.sh.historial.length = 0;
      ctx.sh.guardarHistorial && ctx.sh.guardarHistorial();
      return 0;
    }
    const h = ctx.sh.historial;
    const n = ctx.args[0] ? parseInt(ctx.args[0], 10) : h.length;
    const ancho = String(h.length).length;
    let out = '';
    for (let i = Math.max(0, h.length - n); i < h.length; i++) out += `  ${String(i + 1).padStart(ancho)}  ${h[i]}\n`;
    ctx.out(out);
  });

  function formatoFecha(d, f) {
    return f.replace(/%([a-zA-Z%])/g, (m, c) => {
      switch (c) {
        case 'Y': return String(d.getFullYear());
        case 'y': return dos(d.getFullYear() % 100);
        case 'm': return dos(d.getMonth() + 1);
        case 'd': return dos(d.getDate());
        case 'e': return String(d.getDate()).padStart(2);
        case 'H': return dos(d.getHours());
        case 'M': return dos(d.getMinutes());
        case 'S': return dos(d.getSeconds());
        case 'A': return DIAS_LARGOS[d.getDay()];
        case 'a': return DIAS[d.getDay()];
        case 'B': return MESES_LARGOS[d.getMonth()];
        case 'b': case 'h': return MESES[d.getMonth()];
        case 'j': return String(Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 864e5)).padStart(3, '0');
        case 'u': return String(d.getDay() || 7);
        case 's': return String(Math.floor(d.getTime() / 1000));
        case 'F': return formatoFecha(d, '%Y-%m-%d');
        case 'T': return formatoFecha(d, '%H:%M:%S');
        case 'D': return formatoFecha(d, '%m/%d/%y');
        case 'R': return formatoFecha(d, '%H:%M');
        case 'Z': return zonaHoraria(d);
        case 'n': return '\n';
        case 't': return '\t';
        case '%': return '%';
        default: return m;
      }
    });
  }

  function zonaHoraria(d) {
    try {
      const p = new Intl.DateTimeFormat('es-ES', { timeZoneName: 'short' }).formatToParts(d).find((x) => x.type === 'timeZoneName');
      return p ? p.value : '';
    } catch (e) {
      return '';
    }
  }

  def('date', 'Utilidades', 'muestra la fecha y la hora', 'date [+FORMATO]', [
    ['+%Y-%m-%d', 'año-mes-día'],
    ['+%H:%M', 'hora:minutos'],
    ['', 'otros: %A día de la semana, %B mes, %S segundos, %s segundos desde 1970'],
  ], async (ctx) => {
    const d = new Date();
    const f = ctx.args.find((a) => a.startsWith('+'));
    ctx.out(formatoFecha(d, f ? f.slice(1) : '%a %e %b %Y %T %Z').replace(/\s+$/, '') + '\n');
  });

  def('cal', 'Utilidades', 'muestra un calendario', 'cal [[MES] AÑO]', [['', 'Ejemplos: cal   cal 3 2027   cal 2027']], async (ctx) => {
    const hoy = new Date();
    const nums = ctx.args.map((a) => parseInt(a, 10));
    if (nums.some(isNaN)) return fallo(ctx, 'argumento no válido');
    let meses;
    if (nums.length === 0) meses = [[hoy.getMonth(), hoy.getFullYear()]];
    else if (nums.length === 1) meses = Array.from({ length: 12 }, (_, i) => [i, nums[0]]);
    else {
      if (nums[0] < 1 || nums[0] > 12) return fallo(ctx, `${nums[0]} no es un mes válido (1-12)`);
      meses = [[nums[0] - 1, nums[1]]];
    }
    for (const [mes, anio] of meses) {
      const titulo = `${MESES_LARGOS[mes]} ${anio}`;
      ctx.out(' '.repeat(Math.max(0, Math.floor((20 - titulo.length) / 2))) + titulo + '\n');
      ctx.out('lu ma mi ju vi sá do\n');
      const primero = (new Date(anio, mes, 1).getDay() + 6) % 7;
      const dias = new Date(anio, mes + 1, 0).getDate();
      let linea = '   '.repeat(primero);
      for (let dia = 1; dia <= dias; dia++) {
        let t = String(dia).padStart(2);
        if (ctx.esTTY && dia === hoy.getDate() && mes === hoy.getMonth() && anio === hoy.getFullYear()) t = COLOR.inverso + t + COLOR.fin;
        linea += t;
        if ((primero + dia) % 7 === 0) {
          ctx.out(linea + '\n');
          linea = '';
        } else linea += ' ';
      }
      if (linea.trim()) ctx.out(linea.trimEnd() + '\n');
      if (meses.length > 1) ctx.out('\n');
    }
  });

  def('whoami', 'Sistema', 'muestra el nombre de usuario', 'whoami', [], async (ctx) => {
    ctx.out((ctx.env.USER || 'usuario') + '\n');
  });

  def('hostname', 'Sistema', 'muestra el nombre del equipo', 'hostname', [], async (ctx) => {
    ctx.out((ctx.env.HOSTNAME || 'chromebook') + '\n');
  });

  def('uname', 'Sistema', 'muestra información del sistema', 'uname [-a]', [['-a', 'toda la información']], async (ctx) => {
    const { o, error } = opciones(ctx.args, 'asnrmo', '', { all: 'a' });
    if (error) return fallo(ctx, error);
    const ua = navigator.userAgent;
    const ver = (/Chrome\/([\d.]+)/.exec(ua) || [])[1] || '?';
    const maq = /aarch64|arm/i.test(ua) ? 'aarch64' : 'x86_64';
    const partes = [];
    if (o.a || o.s || !Object.keys(o).length) partes.push('ChromeOS');
    if (o.a || o.n) partes.push(ctx.env.HOSTNAME || 'chromebook');
    if (o.a || o.r) partes.push(ver);
    if (o.a || o.m) partes.push(maq);
    if (o.a || o.o) partes.push('Terminal-Web');
    ctx.out(partes.join(' ') + '\n');
  });

  def('env', 'Sistema', 'muestra las variables de entorno', 'env', [], async (ctx) => {
    ctx.out(Object.keys(ctx.env).sort().map((k) => `${k}=${ctx.env[k]}`).join('\n') + '\n');
  });

  def('printenv', 'Sistema', 'muestra el valor de variables', 'printenv [VARIABLE]...', [], async (ctx) => {
    if (!ctx.args.length) return C.env.run(ctx);
    let estado = 0;
    for (const v of ctx.args) {
      if (ctx.env[v] === undefined) estado = 1;
      else ctx.out(ctx.env[v] + '\n');
    }
    return estado;
  });

  def('export', 'Sistema', 'crea o cambia una variable (VAR=valor)', 'export VARIABLE=VALOR', [['', 'Ejemplo: export NOMBRE=Ana   y luego   echo $NOMBRE']], async (ctx) => {
    if (!ctx.args.length) {
      ctx.out(Object.keys(ctx.env).sort().map((k) => `declare -x ${k}="${ctx.env[k]}"`).join('\n') + '\n');
      return 0;
    }
    for (const a of ctx.args) {
      const i = a.indexOf('=');
      const k = i >= 0 ? a.slice(0, i) : a;
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
        ctx.err(`bash: export: «${a}»: no es un identificador válido\n`);
        return 1;
      }
      if (i >= 0) ctx.env[k] = a.slice(i + 1);
      else if (ctx.env[k] === undefined) ctx.env[k] = '';
    }
  });

  def('unset', 'Sistema', 'borra una variable', 'unset VARIABLE...', [], async (ctx) => {
    for (const k of ctx.args) {
      if (['HOME', 'PWD'].includes(k)) continue;
      delete ctx.env[k];
    }
  });

  def('alias', 'Sistema', 'crea atajos para órdenes', "alias NOMBRE='ORDEN'", [['', "Ejemplo: alias ll='ls -l'   (para que dure, añádelo a ~/.bashrc)"]], async (ctx) => {
    const sh = ctx.sh;
    const mostrar = (k) => `alias ${k}='${sh.alias.get(k)}'\n`;
    if (!ctx.args.length) {
      for (const k of [...sh.alias.keys()].sort()) ctx.out(mostrar(k));
      return 0;
    }
    let estado = 0;
    for (const a of ctx.args) {
      const i = a.indexOf('=');
      if (i > 0) sh.alias.set(a.slice(0, i), a.slice(i + 1));
      else if (sh.alias.has(a)) ctx.out(mostrar(a));
      else {
        ctx.err(`bash: alias: ${a}: no se encontró\n`);
        estado = 1;
      }
    }
    return estado;
  });

  def('unalias', 'Sistema', 'borra un alias', 'unalias [-a] NOMBRE...', [['-a', 'borra todos']], async (ctx) => {
    if (ctx.args[0] === '-a') {
      ctx.sh.alias.clear();
      return 0;
    }
    let estado = 0;
    for (const a of ctx.args) {
      if (!ctx.sh.alias.delete(a)) {
        ctx.err(`bash: unalias: ${a}: no se encontró\n`);
        estado = 1;
      }
    }
    return estado;
  });

  def('which', 'Sistema', 'indica dónde está una orden', 'which ORDEN...', [], async (ctx) => {
    let estado = 0;
    for (const a of ctx.args) {
      if (C[a]) ctx.out(`/bin/${a}\n`);
      else estado = 1;
    }
    return estado;
  });

  def('type', 'Sistema', 'indica qué tipo de orden es', 'type ORDEN...', [], async (ctx) => {
    let estado = 0;
    for (const a of ctx.args) {
      if (ctx.sh.alias.has(a)) ctx.out(`${a} es un alias de «${ctx.sh.alias.get(a)}»\n`);
      else if (C[a]) ctx.out(`${a} es /bin/${a}\n`);
      else {
        ctx.err(`bash: type: ${a}: no se encontró\n`);
        estado = 1;
      }
    }
    return estado;
  });

  def('sleep', 'Utilidades', 'espera unos segundos', 'sleep SEGUNDOS', [], async (ctx) => {
    const s = parseFloat(ctx.args[0]);
    if (isNaN(s) || s < 0) return fallo(ctx, 'intervalo de tiempo no válido');
    const fin = Date.now() + s * 1000;
    while (Date.now() < fin) {
      if (ctx.interrumpido()) return 130;
      await new Promise((r) => setTimeout(r, Math.min(100, fin - Date.now())));
    }
  });

  def('true', 'Utilidades', 'no hace nada y termina con éxito', 'true', [], async () => 0);
  def('false', 'Utilidades', 'no hace nada y termina con error', 'false', [], async () => 1);

  def('exit', 'Sistema', 'termina un script, o la sesión', 'exit [CÓDIGO]', [], async (ctx) => {
    const codigo = ctx.args[0] !== undefined ? parseInt(ctx.args[0], 10) || 0 : ctx.sh.estado;
    if (ctx.sh.profundidad > 0) {
      ctx.sh.saliendo = true;
      return codigo;
    }
    ctx.out('logout\n');
    window.close();
    ctx.out('Puedes cerrar esta ventana o pestaña cuando quieras.\n');
    return codigo;
  });

  async function ejecutarArchivo(ctx, mismoEntorno) {
    const nombre = ctx.args[0];
    if (!nombre) return fallo(ctx, 'falta el nombre del script');
    const p = ctx.resolver(nombre);
    let texto;
    try {
      const s = await ctx.fs.stat(p);
      if (!s) throw new FsError('ENOENT');
      if (s.type === 'dir') throw new FsError('EISDIR');
      texto = await ctx.fs.leerTexto(p);
    } catch (e) {
      ctx.err(`bash: ${nombre}: ${e.message}\n`);
      return 127;
    }
    const sh = ctx.sh;
    const opciones = ctx.esTTY ? {} : { salida: ctx.out };
    if (mismoEntorno) {
      const r = await sh.ejecutarScript(texto, ctx.args.slice(1), opciones);
      sh.saliendo = false;
      return r;
    }
    const env = Object.assign({}, sh.env);
    const alias = new Map(sh.alias);
    try {
      return await sh.ejecutarScript(texto, ctx.args.slice(1), opciones);
    } finally {
      sh.saliendo = false;
      for (const k of Object.keys(sh.env)) delete sh.env[k];
      Object.assign(sh.env, env);
      sh.alias = alias;
    }
  }

  def('sh', 'Sistema', 'ejecuta un script (archivo con órdenes, una por línea)', 'sh SCRIPT [ARGUMENTOS]...', [
    ['', 'Dentro del script: $1, $2... son los argumentos y $# cuántos hay.'],
    ['', 'También: ./script.sh'],
    ['', 'No admite if/for/while; solo órdenes encadenadas con ; && || y |.'],
  ], (ctx) => ejecutarArchivo(ctx, false));
  def('bash', 'Sistema', 'igual que sh', 'bash SCRIPT [ARGUMENTOS]...', [], (ctx) => ejecutarArchivo(ctx, false));
  def('source', 'Sistema', 'ejecuta un script en la sesión actual (p. ej. source ~/.bashrc)', 'source FICHERO', [], (ctx) => ejecutarArchivo(ctx, true));
  C['.'] = Object.assign({}, C.source, { desc: 'igual que source' });

  def('basename', 'Utilidades', 'quita la ruta y deja solo el nombre', 'basename RUTA [SUFIJO]', [], async (ctx) => {
    if (!ctx.args.length) return fallo(ctx, 'falta un operando');
    let b = ruta.basename(ctx.args[0]);
    if (ctx.args[1] && b.endsWith(ctx.args[1]) && b !== ctx.args[1]) b = b.slice(0, -ctx.args[1].length);
    ctx.out(b + '\n');
  });

  def('dirname', 'Utilidades', 'quita el nombre y deja la ruta', 'dirname RUTA', [], async (ctx) => {
    if (!ctx.args.length) return fallo(ctx, 'falta un operando');
    const a = ctx.args[0].replace(/\/+$/, '');
    const i = a.lastIndexOf('/');
    ctx.out((i < 0 ? '.' : i === 0 ? '/' : a.slice(0, i)) + '\n');
  });

  def('realpath', 'Utilidades', 'muestra la ruta completa', 'realpath FICHERO...', [], async (ctx) => {
    for (const a of ctx.args.length ? ctx.args : ['.']) ctx.out(ctx.resolver(a) + '\n');
  });

  def('seq', 'Utilidades', 'escribe una secuencia de números', 'seq [INICIO [PASO]] FIN', [['', 'Ejemplo: seq 1 5']], async (ctx) => {
    const n = ctx.args.map(Number);
    if (!n.length || n.some(isNaN)) return fallo(ctx, 'argumento no válido');
    const [ini, paso, fin] = n.length === 1 ? [1, 1, n[0]] : n.length === 2 ? [n[0], 1, n[1]] : n;
    if (paso === 0) return fallo(ctx, 'el paso no puede ser cero');
    let out = '';
    let c = 0;
    for (let x = ini; paso > 0 ? x <= fin : x >= fin; x += paso) {
      out += +x.toFixed(10) + '\n';
      if (++c > 100000) break;
    }
    ctx.out(out);
  });

  // ---------- calculadora ----------
  function calcular(expr, entera) {
    const toks = expr.match(/\d+(?:[.,]\d+)?|[A-Za-z_]+|\*\*|[-+*/%^()]|\S/g) || [];
    let i = 0;
    const sig = () => toks[i];
    const tomar = (t) => {
      if (toks[i] !== t) throw new Error(`se esperaba «${t}»`);
      i++;
    };
    const FUN = { sqrt: Math.sqrt, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil, sin: Math.sin, cos: Math.cos, tan: Math.tan, log: Math.log10, ln: Math.log };
    const suma = () => {
      let v = prod();
      while (sig() === '+' || sig() === '-') v = toks[i++] === '+' ? v + prod() : v - prod();
      return v;
    };
    const prod = () => {
      let v = pot();
      while (sig() === '*' || sig() === '/' || sig() === '%') {
        const op = toks[i++];
        const d = pot();
        if ((op === '/' || op === '%') && d === 0) throw new Error('división por cero');
        v = op === '*' ? v * d : op === '/' ? (entera ? Math.trunc(v / d) : v / d) : v % d;
      }
      return v;
    };
    const pot = () => {
      const b = unario();
      if (sig() === '^' || sig() === '**') {
        i++;
        return Math.pow(b, pot());
      }
      return b;
    };
    const unario = () => {
      if (sig() === '-') {
        i++;
        return -unario();
      }
      if (sig() === '+') {
        i++;
        return unario();
      }
      return primario();
    };
    const primario = () => {
      const t = toks[i++];
      if (t === undefined) throw new Error('expresión incompleta');
      if (t === '(') {
        const v = suma();
        tomar(')');
        return v;
      }
      if (/^\d/.test(t)) return parseFloat(t.replace(',', '.'));
      if (t === 'pi') return Math.PI;
      if (t === 'e') return Math.E;
      if (FUN[t]) {
        tomar('(');
        const v = suma();
        tomar(')');
        return FUN[t](v);
      }
      throw new Error(`símbolo desconocido «${t}»`);
    };
    const v = suma();
    if (i < toks.length) throw new Error(`símbolo inesperado «${toks[i]}»`);
    return Number.isInteger(v) ? String(v) : String(parseFloat(v.toPrecision(12)));
  }

  def('calc', 'Utilidades', 'calculadora: calc 2+3*4', 'calc EXPRESIÓN', [
    ['+ - * / % ^', 'operaciones (^ es potencia)'],
    ['sqrt() abs() round()', 'funciones; también sin, cos, tan, log, ln, floor, ceil'],
    ['pi, e', 'constantes'],
    ['', "Usa comillas si hay * o paréntesis: calc '(2+3)*4'"],
  ], async (ctx) => {
    const expr = ctx.args.join(' ') || (ctx.entrada || '').trim();
    if (!expr) return fallo(ctx, 'falta la expresión');
    try {
      ctx.out(calcular(expr, false) + '\n');
    } catch (e) {
      ctx.err(`calc: ${e.message}\n`);
      return 1;
    }
  });

  def('expr', 'Utilidades', 'calcula una expresión entera', 'expr 2 + 3', [], async (ctx) => {
    try {
      const r = calcular(ctx.args.join(' '), true);
      ctx.out(r + '\n');
      return r === '0' ? 1 : 0;
    } catch (e) {
      ctx.err(`expr: ${e.message}\n`);
      return 2;
    }
  });

  // =====================================================================
  // CARPETAS DEL CHROMEBOOK
  // =====================================================================
  def('mount', 'Chromebook', 'conecta una carpeta real del Chromebook en /mnt', 'mount [NOMBRE]  |  mount -l  |  mount -r NOMBRE', [
    ['(sin nada)', 'abre el selector para elegir una carpeta (p. ej. una dentro de Descargas)'],
    ['NOMBRE', 'nombre con el que aparecerá en /mnt'],
    ['-l', 'lista las carpetas conectadas'],
    ['-r NOMBRE', 'vuelve a pedir permiso para una carpeta conectada'],
    ['', 'Si no te deja elegir «Descargas» directamente, crea una subcarpeta dentro y elige esa.'],
  ], async (ctx) => {
    const { o, resto, error } = opciones(ctx.args, 'lr');
    if (error) return fallo(ctx, error);
    const fs = ctx.fs;
    if (o.l) {
      if (!fs.montajes.size) ctx.out('No hay carpetas conectadas. Escribe «mount» para conectar una.\n');
      for (const [n, m] of fs.montajes) {
        const ok = await m.permiso(false);
        ctx.out(`${m.raiz.name} en /mnt/${n} ${ok ? '(lectura y escritura)' : `(sin permiso: escribe «mount -r ${n}»)`}\n`);
      }
      return 0;
    }
    if (o.r) {
      const n = resto[0];
      const m = fs.montajes.get(n);
      if (!m) {
        ctx.err(`mount: no hay ninguna carpeta llamada «${n || ''}». Mira «mount -l».\n`);
        return 1;
      }
      if (await m.permiso(true)) {
        ctx.out(`Permiso concedido para /mnt/${n}\n`);
        return 0;
      }
      ctx.err('mount: permiso denegado\n');
      return 1;
    }
    if (typeof window.showDirectoryPicker !== 'function') {
      ctx.err('mount: este navegador no permite abrir carpetas (puede que lo haya bloqueado el administrador).\n       Usa «importar» para traer archivos y «exportar» para descargarlos.\n');
      return 1;
    }
    let handle;
    try {
      handle = await window.showDirectoryPicker({ id: 'terminal', mode: 'readwrite' });
    } catch (e) {
      if (e.name === 'AbortError') {
        ctx.err('mount: cancelado\n');
        return 1;
      }
      ctx.err(`mount: no se pudo abrir la carpeta (${e.message}).\n       Si no te deja elegir Descargas, crea una subcarpeta dentro y elige esa.\n`);
      return 1;
    }
    for (const [n, m] of fs.montajes) {
      try {
        if (await m.raiz.isSameEntry(handle)) {
          await fs.montar(n, handle);
          ctx.out(`Esa carpeta ya estaba conectada en /mnt/${n}\n`);
          return 0;
        }
      } catch (e) {
        /* ignorar */
      }
    }
    let base = (resto[0] || handle.name || 'carpeta').replace(/[\/\s]+/g, '_');
    let nombre = base;
    for (let k = 2; fs.montajes.has(nombre); k++) nombre = `${base}${k}`;
    if (!(await fs.esDir('/mnt'))) await fs.crearDir('/mnt', true);
    await fs.montar(nombre, handle);
    ctx.out(`Carpeta «${handle.name}» conectada en /mnt/${nombre}\nPrueba:  cd /mnt/${nombre}\n`);
    ctx.out('Cuidado: ahí los cambios (rm, mv, nano...) afectan a tus archivos reales.\n');
  });

  def('umount', 'Chromebook', 'desconecta una carpeta de /mnt (no borra nada)', 'umount NOMBRE', [], async (ctx) => {
    if (!ctx.args.length) return fallo(ctx, 'falta el nombre (mira «mount -l»)');
    let estado = 0;
    for (const a of ctx.args) {
      const n = a.replace(/^\/?mnt\//, '').replace(/\/$/, '');
      if (!ctx.fs.montajes.has(n)) {
        ctx.err(`umount: ${a}: no está montado\n`);
        estado = 1;
        continue;
      }
      if (ctx.env.PWD === '/mnt/' + n || ctx.env.PWD.startsWith('/mnt/' + n + '/')) ctx.env.PWD = '/mnt';
      await ctx.fs.desmontar(n);
      ctx.out(`Desconectada /mnt/${n}\n`);
    }
    return estado;
  });

  def('importar', 'Chromebook', 'trae archivos del Chromebook al directorio actual', 'importar [DIRECTORIO]', [
    ['', 'Abre el selector de archivos; se pueden elegir varios.'],
  ], async (ctx) => {
    const destino = ctx.resolver(ctx.args[0] || '.');
    if (!(await ctx.fs.esDir(destino))) {
      ctx.err(`importar: ${ctx.args[0]}: No es un directorio\n`);
      return 1;
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    const archivos = await new Promise((res) => {
      input.addEventListener('change', () => res([...input.files]));
      input.addEventListener('cancel', () => res([]));
      input.click();
    });
    if (!archivos.length) {
      ctx.err('importar: no se ha elegido ningún archivo\n');
      return 1;
    }
    for (const f of archivos) {
      await ctx.fs.escribir(ruta.unir(destino, f.name), new Uint8Array(await f.arrayBuffer()));
      ctx.out(`importado: ${f.name} (${humano(f.size)})\n`);
    }
  });

  def('exportar', 'Chromebook', 'descarga archivos a la carpeta Descargas del Chromebook', 'exportar FICHERO...', [], async (ctx) => {
    if (!ctx.args.length) return fallo(ctx, 'falta el archivo');
    let estado = 0;
    for (const a of ctx.args) {
      const p = ctx.resolver(a);
      const s = await ctx.fs.stat(p);
      if (!s || s.type !== 'file') {
        ctx.err(`exportar: ${a}: ${s ? 'Es un directorio (solo se pueden exportar archivos)' : 'No existe el archivo o el directorio'}\n`);
        estado = 1;
        continue;
      }
      const blob = new Blob([await ctx.fs.leer(p)]);
      const url = URL.createObjectURL(blob);
      const enlace = document.createElement('a');
      enlace.href = url;
      enlace.download = ruta.basename(p);
      document.body.appendChild(enlace);
      enlace.click();
      enlace.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      ctx.out(`descargado: ${ruta.basename(p)}\n`);
    }
    return estado;
  });

  def('tema', 'Chromebook', 'cambia los colores y el tamaño de letra del terminal', 'tema [clasico|verde|ambar|claro] | tema letra N', [
    ['clasico', 'gris claro sobre negro'],
    ['verde', 'fósforo verde'],
    ['ambar', 'monitor ámbar'],
    ['claro', 'texto negro sobre fondo blanco'],
    ['letra N', 'tamaño de letra en píxeles (10-32)'],
  ], async (ctx) => {
    const a = ctx.args[0];
    if (!a) {
      ctx.out(`Tema actual: ${TC.temaActual()}. Disponibles: ${Object.keys(TC.TEMAS).join(', ')}\n`);
      return 0;
    }
    if (a === 'letra') {
      const n = parseInt(ctx.args[1], 10);
      if (!(n >= 10 && n <= 32)) return fallo(ctx, 'el tamaño debe estar entre 10 y 32');
      TC.cambiarLetra(n);
      return 0;
    }
    const t = a.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (!TC.TEMAS[t]) return fallo(ctx, `tema desconocido «${a}»`);
    TC.aplicarTema(t);
  });

  // =====================================================================
  // AYUDA
  // =====================================================================
  function textoAyuda(nombre) {
    const d = C[nombre];
    let s = `Uso: ${d.uso}\n${d.desc.charAt(0).toUpperCase() + d.desc.slice(1)}.\n`;
    if (d.opciones.length) {
      s += '\n';
      const w = Math.min(26, Math.max(...d.opciones.map(([a]) => a.length)));
      for (const [a, b] of d.opciones) s += a ? `  ${a.padEnd(w)}  ${b}\n` : `  ${b}\n`;
    }
    return s;
  }

  const ORDEN_CATEGORIAS = ['Navegación', 'Archivos', 'Leer', 'Texto', 'Editor', 'Python', 'Chromebook', 'Utilidades', 'Sistema'];

  def('help', 'Sistema', 'muestra las órdenes disponibles', 'help [ORDEN]', [], async (ctx) => {
    if (ctx.args[0]) {
      if (!C[ctx.args[0]]) {
        ctx.err(`help: no hay ayuda para «${ctx.args[0]}»\n`);
        return 1;
      }
      ctx.out(textoAyuda(ctx.args[0]));
      return 0;
    }
    const tty = ctx.esTTY;
    let s = 'Órdenes disponibles. Escribe «help ORDEN» o «man ORDEN» para ver más detalles.\n';
    for (const cat of ORDEN_CATEGORIAS) {
      s += `\n${tty ? '\x1b[1m' + cat + COLOR.fin : cat}\n`;
      for (const [n, d] of Object.entries(C)) {
        if (d.categoria !== cat || n === '.' || n === 'ayuda') continue;
        s += `  ${n.padEnd(10)} ${d.desc}\n`;
      }
    }
    s += '\nTrucos: Tab completa nombres · ↑/↓ recorren el historial · Ctrl+C cancela · Ctrl+L limpia\n';
    s += 'Símbolos: | pasa la salida a otra orden · > guarda en archivo · >> añade · && encadena\n';
    ctx.out(s);
  });
  C.ayuda = Object.assign({}, C.help, { desc: 'igual que help' });

  def('man', 'Sistema', 'muestra el manual de una orden', 'man ORDEN', [], async (ctx) => {
    const n = ctx.args[0];
    if (!n) {
      ctx.err('¿Qué página de manual desea?\nPor ejemplo: man ls\n');
      return 1;
    }
    if (!C[n]) {
      ctx.err(`No existe entrada de manual para ${n}\n`);
      return 16;
    }
    const d = C[n];
    let s = `${n.toUpperCase()}(1)                Manual del terminal                ${n.toUpperCase()}(1)\n\n`;
    s += `NOMBRE\n       ${n} - ${d.desc}\n\nSINOPSIS\n       ${d.uso}\n`;
    if (d.opciones.length) {
      s += '\nOPCIONES\n';
      for (const [a, b] of d.opciones) s += a ? `       ${a}\n              ${b}\n\n` : `       ${b}\n\n`;
    }
    s += `\nCATEGORÍA\n       ${d.categoria}\n`;
    if (!ctx.esTTY) {
      ctx.out(s);
      return 0;
    }
    await TC.paginador(ctx.term, s, `man ${n}`);
  });

  TC.textoAyuda = textoAyuda;
  TC.calcular = calcular;
})();
