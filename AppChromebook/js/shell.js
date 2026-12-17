// Intérprete: análisis léxico, sintáctico, expansión (variables, ~, comodines) y ejecución
(function () {
  'use strict';
  const TC = (window.TC = window.TC || {});
  const { ruta, FsError } = TC;

  class ErrorSintaxis extends Error {}

  // ---------- análisis léxico ----------
  function leerVariable(src, i) {
    const sig = src[i + 1];
    if (sig === undefined) return null;
    if (sig === '{') {
      const fin = src.indexOf('}', i + 2);
      if (fin < 0) throw new ErrorSintaxis('falta «}»');
      return { nombre: src.slice(i + 2, fin), fin: fin + 1 };
    }
    if ('?$#@*'.includes(sig) || /[0-9]/.test(sig)) return { nombre: sig, fin: i + 2 };
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i + 1));
    if (m) return { nombre: m[0], fin: i + 1 + m[0].length };
    return null;
  }

  function lexer(src) {
    const toks = [];
    let segs = null;
    let i = 0;
    const n = src.length;
    const meter = (seg) => {
      if (!segs) segs = [];
      const ult = segs[segs.length - 1];
      if (seg.t === 'lit' && ult && ult.t === 'lit' && ult.q === seg.q) ult.v += seg.v;
      else segs.push(seg);
    };
    const finPalabra = () => {
      if (segs) toks.push({ k: 'w', segs });
      segs = null;
    };
    const op = (v, largo) => {
      finPalabra();
      toks.push({ k: 'op', v });
      i += largo;
    };

    while (i < n) {
      const c = src[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
        finPalabra();
        i++;
        continue;
      }
      if (c === '#' && !segs) break;
      if (c === "'") {
        const j = src.indexOf("'", i + 1);
        if (j < 0) throw new ErrorSintaxis('comilla simple sin cerrar');
        meter({ t: 'lit', v: src.slice(i + 1, j), q: true });
        i = j + 1;
        continue;
      }
      if (c === '"') {
        i++;
        let buf = '';
        let cerrada = false;
        while (i < n) {
          const ch = src[i];
          if (ch === '"') {
            cerrada = true;
            i++;
            break;
          }
          if (ch === '\\' && i + 1 < n && '"\\$`'.includes(src[i + 1])) {
            buf += src[i + 1];
            i += 2;
            continue;
          }
          if (ch === '$') {
            const r = leerVariable(src, i);
            if (r) {
              meter({ t: 'lit', v: buf, q: true });
              buf = '';
              meter({ t: 'var', nombre: r.nombre, q: true });
              i = r.fin;
              continue;
            }
          }
          buf += ch;
          i++;
        }
        if (!cerrada) throw new ErrorSintaxis('comilla doble sin cerrar');
        meter({ t: 'lit', v: buf, q: true });
        continue;
      }
      if (c === '\\') {
        if (i + 1 < n) meter({ t: 'lit', v: src[i + 1], q: true });
        i += 2;
        continue;
      }
      if (c === '$') {
        const r = leerVariable(src, i);
        if (r) {
          meter({ t: 'var', nombre: r.nombre, q: false });
          i = r.fin;
          continue;
        }
      }
      if (c === '2' && !segs && src[i + 1] === '>') {
        if (src.startsWith('2>&1', i)) op('2>&1', 4);
        else if (src[i + 2] === '>') op('2>>', 3);
        else op('2>', 2);
        continue;
      }
      if (c === '&' && src[i + 1] === '>') {
        op('&>', 2);
        continue;
      }
      if ('|&;<>'.includes(c)) {
        const dos = src.slice(i, i + 2);
        if (dos === '||' || dos === '&&' || dos === '>>') op(dos, 2);
        else op(c, 1);
        continue;
      }
      if (c === '~' && !segs && (i + 1 >= n || ' \t/;|&<>'.includes(src[i + 1]))) {
        meter({ t: 'tilde' });
        i++;
        continue;
      }
      meter({ t: 'lit', v: c, q: false });
      i++;
    }
    finPalabra();
    return toks;
  }

  // ---------- análisis sintáctico ----------
  function parser(toks) {
    const lista = [];
    let op = null;
    let tuberia = [];
    let cmd = { palabras: [], redirs: [] };
    const vacio = () => !cmd.palabras.length && !cmd.redirs.length;
    const cerrarCmd = (cerca) => {
      if (vacio()) throw new ErrorSintaxis(`error sintáctico cerca del elemento inesperado «${cerca}»`);
      tuberia.push(cmd);
      cmd = { palabras: [], redirs: [] };
    };
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.k === 'w') {
        cmd.palabras.push(t);
        continue;
      }
      switch (t.v) {
        case '|':
          cerrarCmd('|');
          break;
        case '&&':
        case '||':
        case ';':
        case '&':
          cerrarCmd(t.v);
          lista.push({ op, tuberia });
          tuberia = [];
          op = t.v === '&' ? ';' : t.v;
          break;
        case '2>&1':
          cmd.redirs.push({ tipo: '2>&1' });
          break;
        default: {
          const sig = toks[i + 1];
          if (!sig || sig.k !== 'w')
            throw new ErrorSintaxis(`error sintáctico cerca del elemento inesperado «${sig ? sig.v : 'nueva línea'}»`);
          cmd.redirs.push({ tipo: t.v, destino: sig });
          i++;
        }
      }
    }
    if (!vacio()) cerrarCmd('');
    else if (tuberia.length || op === '&&' || op === '||')
      throw new ErrorSintaxis('error sintáctico: falta una orden al final de la línea');
    if (tuberia.length) lista.push({ op, tuberia });
    return lista;
  }

  // ---------- comodines ----------
  const escaparGlob = (s) => s.replace(/[*?[\\]/g, '\\$&');
  const quitarEscapes = (s) => s.replace(/\\(.)/g, '$1');
  function tieneGlob(s) {
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\\') {
        i++;
        continue;
      }
      if (s[i] === '*' || s[i] === '?' || s[i] === '[') return true;
    }
    return false;
  }
  function globARegex(p) {
    let re = '^';
    for (let i = 0; i < p.length; i++) {
      const c = p[i];
      if (c === '\\') {
        i++;
        re += (p[i] || '').replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
      } else if (c === '*') re += '.*';
      else if (c === '?') re += '.';
      else if (c === '[') {
        const fin = p.indexOf(']', i + 2);
        if (fin < 0) re += '\\[';
        else {
          let clase = p.slice(i + 1, fin);
          if (clase[0] === '!') clase = '^' + clase.slice(1);
          re += '[' + clase.replace(/\\/g, '\\\\') + ']';
          i = fin;
        }
      } else re += c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    }
    return new RegExp(re + '$');
  }

  // ---------- shell ----------
  class Shell {
    constructor(vfs, term) {
      this.fs = vfs;
      this.term = term;
      this.env = {
        HOME: '/home/usuario',
        USER: 'usuario',
        HOSTNAME: 'chromebook',
        SHELL: '/bin/bash',
        LANG: 'es_ES.UTF-8',
        PATH: '/bin:/usr/bin',
        TERM: 'xterm-256color',
      };
      this.env.PWD = this.env.HOME;
      this.alias = new Map();
      this.historial = [];
      this.estado = 0;
      this.posicionales = [];
      this.interrumpido = false;
      this.profundidad = 0;
    }

    get cwd() {
      return this.env.PWD;
    }

    resolver(p) {
      if (p === '~' || p.startsWith('~/')) p = this.env.HOME + p.slice(1);
      return ruta.normalizar(p, this.cwd);
    }

    variable(nombre) {
      if (nombre === '?') return String(this.estado);
      if (nombre === '$') return '4242';
      if (nombre === '#') return String(this.posicionales.length);
      if (nombre === '@' || nombre === '*') return this.posicionales.join(' ');
      if (/^[0-9]$/.test(nombre)) return nombre === '0' ? 'bash' : this.posicionales[+nombre - 1] || '';
      return this.env[nombre] !== undefined ? String(this.env[nombre]) : '';
    }

    async expandir(palabra) {
      let val = '';
      let pat = '';
      let glob = false;
      let soloVarsSinComillas = true;
      for (const s of palabra.segs) {
        if (s.t === 'lit') {
          val += s.v;
          if (s.q) pat += escaparGlob(s.v);
          else {
            pat += s.v.replace(/\\/g, '\\\\');
            if (/[*?[]/.test(s.v)) glob = true;
          }
          soloVarsSinComillas = false;
        } else if (s.t === 'var') {
          const v = this.variable(s.nombre);
          val += v;
          pat += escaparGlob(v);
          if (s.q) soloVarsSinComillas = false;
        } else if (s.t === 'tilde') {
          val += this.env.HOME;
          pat += escaparGlob(this.env.HOME);
          soloVarsSinComillas = false;
        }
      }
      if (soloVarsSinComillas && val === '') return [];
      if (glob) {
        const res = await this.glob(pat);
        if (res.length) return res;
      }
      return [val];
    }

    async glob(pat) {
      const abs = pat.startsWith('/');
      const segs = pat.split('/').filter(Boolean);
      let actuales = [{ mostrar: abs ? '/' : '', real: abs ? '/' : this.cwd }];
      const unirM = (m, s) => (m === '' ? s : m.endsWith('/') ? m + s : m + '/' + s);
      for (let k = 0; k < segs.length; k++) {
        const seg = segs[k];
        const ultimo = k === segs.length - 1;
        const nuevos = [];
        if (!tieneGlob(seg)) {
          const lit = quitarEscapes(seg);
          for (const a of actuales) nuevos.push({ mostrar: unirM(a.mostrar, lit), real: ruta.normalizar(lit, a.real) });
        } else {
          const re = globARegex(seg);
          for (const a of actuales) {
            let lista;
            try {
              if (!(await this.fs.esDir(a.real))) continue;
              lista = await this.fs.listar(a.real);
            } catch (e) {
              continue;
            }
            for (const e of lista) {
              if (e.name.startsWith('.') && !seg.startsWith('.')) continue;
              if (!re.test(e.name)) continue;
              if (!ultimo && e.type !== 'dir') continue;
              nuevos.push({ mostrar: unirM(a.mostrar, e.name), real: ruta.unir(a.real, e.name) });
            }
          }
        }
        actuales = nuevos;
        if (!actuales.length) break;
      }
      const out = [];
      for (const a of actuales) {
        try {
          if (await this.fs.existe(a.real)) out.push(a.mostrar);
        } catch (e) {
          /* ignorar */
        }
      }
      return out.sort((x, y) => x.localeCompare(y, 'es'));
    }

    // Ejecuta una línea completa. Devuelve el código de salida.
    async ejecutar(linea, opciones) {
      opciones = opciones || {};
      let lista;
      try {
        lista = parser(lexer(linea));
      } catch (e) {
        if (e instanceof ErrorSintaxis) {
          this.term.escribir(`bash: ${e.message}\n`);
          this.estado = 2;
          return 2;
        }
        throw e;
      }
      for (const item of lista) {
        if (this.interrumpido) break;
        if (item.op === '&&' && this.estado !== 0) continue;
        if (item.op === '||' && this.estado === 0) continue;
        this.estado = await this.ejecutarTuberia(item.tuberia, opciones);
        if (this.saliendo) break;
      }
      return this.estado;
    }

    async ejecutarTuberia(cmds, opciones) {
      let entrada = opciones.entrada !== undefined ? opciones.entrada : null;
      let estado = 0;
      for (let i = 0; i < cmds.length; i++) {
        if (this.interrumpido) return 130;
        const ultimo = i === cmds.length - 1;
        const buf = [];
        const salida = ultimo ? opciones.salida || ((s) => this.term.escribir(s)) : (s) => buf.push(String(s));
        const esTTY = ultimo && !opciones.salida;
        estado = await this.ejecutarCmd(cmds[i], entrada, salida, esTTY);
        entrada = buf.join('');
      }
      return estado;
    }

    async ejecutarCmd(cmd, entrada, salida, esTTY) {
      const term = this.term;
      const errTerm = (s) => term.escribir(String(s));
      let argv = [];
      for (const w of cmd.palabras) argv.push(...(await this.expandir(w)));

      // asignaciones VAR=valor
      const asignaciones = [];
      while (argv.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[0])) {
        const s = argv.shift();
        const p = s.indexOf('=');
        asignaciones.push([s.slice(0, p), s.slice(p + 1)]);
      }
      if (!argv.length) {
        for (const [k, v] of asignaciones) this.env[k] = v;
        if (!cmd.redirs.length) return 0;
      }

      // alias (un nivel)
      if (argv.length && this.alias.has(argv[0]) && cmd.palabras[0].segs.every((s) => s.t === 'lit' && !s.q)) {
        const extra = [];
        for (const t of lexer(this.alias.get(argv[0]))) if (t.k === 'w') extra.push(...(await this.expandir(t)));
        argv = extra.concat(argv.slice(1));
      }

      // redirecciones
      let archivoOut = null;
      let archivoErr = null;
      let errAOut = false;
      for (const r of cmd.redirs) {
        if (r.tipo === '2>&1') {
          errAOut = true;
          continue;
        }
        const objetivo = (await this.expandir(r.destino))[0];
        if (objetivo === undefined || objetivo === '') {
          errTerm('bash: redirección ambigua\n');
          return 1;
        }
        const p = this.resolver(objetivo);
        if (r.tipo === '<') {
          if (p === '/dev/null') {
            entrada = '';
            continue;
          }
          try {
            entrada = await this.fs.leerTexto(p);
          } catch (e) {
            errTerm(`bash: ${objetivo}: ${e.message}\n`);
            return 1;
          }
        } else if (r.tipo === '>' || r.tipo === '>>') archivoOut = { p, anadir: r.tipo === '>>', buf: [], nombre: objetivo };
        else if (r.tipo === '2>' || r.tipo === '2>>') archivoErr = { p, anadir: r.tipo === '2>>', buf: [], nombre: objetivo };
        else if (r.tipo === '&>') {
          archivoOut = { p, anadir: false, buf: [], nombre: objetivo };
          errAOut = true;
        }
      }
      const out = archivoOut ? (s) => archivoOut.buf.push(String(s)) : salida;
      const err = archivoErr ? (s) => archivoErr.buf.push(String(s)) : errAOut ? out : errTerm;

      let estado = 0;
      if (argv.length) {
        const nombre = argv[0];
        const guardado = {};
        for (const [k, v] of asignaciones) {
          guardado[k] = this.env[k];
          this.env[k] = v;
        }
        estado = await this.lanzar(nombre, argv, entrada, out, err, esTTY && !archivoOut);
        for (const k of Object.keys(guardado)) {
          if (guardado[k] === undefined) delete this.env[k];
          else this.env[k] = guardado[k];
        }
      }

      for (const a of [archivoOut, archivoErr]) {
        if (!a || a.p === '/dev/null') continue;
        try {
          await this.fs.escribir(a.p, a.buf.join(''), a.anadir);
        } catch (e) {
          errTerm(`bash: ${a.nombre}: ${e.message}\n`);
          estado = 1;
        }
      }
      return estado;
    }

    async lanzar(nombre, argv, entrada, out, err, esTTY) {
      let def = TC.comandos[nombre];
      if (!def && nombre.includes('/')) {
        argv = ['sh'].concat(argv);
        def = TC.comandos.sh;
      }
      if (!def) {
        err(`${nombre}: orden no encontrada. Escribe «help» para ver las órdenes disponibles.\n`);
        return 127;
      }
      const sh = this;
      const ctx = {
        nombre,
        argv,
        args: argv.slice(1),
        entrada,
        out,
        err,
        esTTY,
        sh,
        fs: this.fs,
        term: this.term,
        env: this.env,
        resolver: (p) => sh.resolver(p),
        interrumpido: () => sh.interrumpido,
      };
      try {
        const r = await def.run(ctx);
        return typeof r === 'number' ? r : 0;
      } catch (e) {
        if (e instanceof FsError) {
          err(`${nombre}: ${e.message}\n`);
          return 1;
        }
        console.error(e);
        err(`${nombre}: error interno: ${e.message}\n`);
        return 1;
      }
    }

    async ejecutarScript(texto, args, opciones) {
      if (this.profundidad > 20) {
        this.term.escribir('bash: demasiados niveles de scripts anidados\n');
        return 1;
      }
      const guardado = this.posicionales;
      this.posicionales = args || [];
      this.profundidad++;
      let estado = 0;
      try {
        const lineas = texto.replace(/\\\r?\n/g, '').split(/\r?\n/);
        for (const l of lineas) {
          if (this.interrumpido || this.saliendo) break;
          const t = l.trim();
          if (!t || t.startsWith('#')) continue;
          estado = await this.ejecutar(l, opciones);
        }
      } finally {
        this.profundidad--;
        this.posicionales = guardado;
      }
      return estado;
    }

    // ---------- autocompletado ----------
    async completar(buffer, cursor) {
      const antes = buffer.slice(0, cursor);
      const despues = buffer.slice(cursor);
      // inicio de la palabra actual (respetando "\ ")
      let ini = antes.length;
      while (ini > 0) {
        const c = antes[ini - 1];
        if ((c === ' ' && antes[ini - 2] !== '\\') || '|;&<>'.includes(c)) break;
        ini--;
      }
      const palabra = antes.slice(ini);
      const previo = antes.slice(0, ini).trim();
      const esOrden = previo === '' || /(\||;|&&|\|\|)$/.test(previo);
      const crudo = palabra.replace(/\\ /g, ' ');

      let candidatos = [];
      let base = '';
      let prefijo = crudo;
      if (esOrden && !crudo.includes('/')) {
        const nombres = new Set([...Object.keys(TC.comandos), ...this.alias.keys()]);
        candidatos = [...nombres].filter((n) => n.startsWith(crudo)).map((n) => ({ nombre: n, dir: false }));
      } else {
        const barra = crudo.lastIndexOf('/');
        base = barra >= 0 ? crudo.slice(0, barra + 1) : '';
        prefijo = barra >= 0 ? crudo.slice(barra + 1) : crudo;
        const dir = this.resolver(base || '.');
        try {
          const lista = await this.fs.listar(dir);
          candidatos = lista
            .filter((e) => e.name.startsWith(prefijo) && (prefijo.startsWith('.') || !e.name.startsWith('.')))
            .map((e) => ({ nombre: e.name, dir: e.type === 'dir' }));
        } catch (e) {
          candidatos = [];
        }
      }
      if (!candidatos.length) return null;
      const esc = (s) => s.replace(/ /g, '\\ ');
      if (candidatos.length === 1) {
        const c = candidatos[0];
        const completo = esc(base + c.nombre) + (c.dir ? '/' : ' ');
        const nuevo = antes.slice(0, ini) + completo;
        return { buffer: nuevo + despues, cursor: nuevo.length };
      }
      let comun = candidatos[0].nombre;
      for (const c of candidatos) {
        let j = 0;
        while (j < comun.length && comun[j] === c.nombre[j]) j++;
        comun = comun.slice(0, j);
      }
      if (comun.length > prefijo.length) {
        const nuevo = antes.slice(0, ini) + esc(base + comun);
        return { buffer: nuevo + despues, cursor: nuevo.length };
      }
      return {
        lista: candidatos.map((c) => c.nombre + (c.dir ? '/' : '')).sort((a, b) => a.localeCompare(b, 'es')),
      };
    }
  }

  TC.Shell = Shell;
  TC.lexer = lexer;
  TC.parser = parser;
  TC.globARegex = globARegex;
})();
