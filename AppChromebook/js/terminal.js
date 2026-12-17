// Pantalla del terminal: salida con colores ANSI, línea de entrada, historial y atajos
(function () {
  'use strict';
  const TC = (window.TC = window.TC || {});

  // ---------- temas ----------
  const ANSI_CLASICO = ['#000000', '#e05555', '#4ec94e', '#d7c34a', '#5c8ff0', '#c66bd6', '#45c1c9', '#d0d0d0'];
  const TEMAS = {
    clasico: { fondo: '#000000', texto: '#d0d0d0', cursor: '#d0d0d0', seleccion: '#444', barra: '#d0d0d0', ansi: ANSI_CLASICO, negrita: '#ffffff' },
    verde: { fondo: '#020a02', texto: '#33ff66', cursor: '#33ff66', seleccion: '#1a4d26', barra: '#33ff66', ansi: ['#020a02', '#7dff9b', '#33ff66', '#b3ffc4', '#66ff8c', '#99ffb0', '#66ffaa', '#33ff66'], negrita: '#c8ffd5' },
    ambar: { fondo: '#0d0800', texto: '#ffb000', cursor: '#ffb000', seleccion: '#4d3500', barra: '#ffb000', ansi: ['#0d0800', '#ffd27a', '#ffb000', '#ffe0a0', '#ffc640', '#ffcf66', '#ffc000', '#ffb000'], negrita: '#ffe7b3' },
    claro: { fondo: '#ffffff', texto: '#1e1e1e', cursor: '#1e1e1e', seleccion: '#b5d5ff', barra: '#1e1e1e', ansi: ['#000000', '#c4161c', '#13831f', '#8a6d00', '#1846c4', '#8f2aa3', '#0b7d85', '#1e1e1e'], negrita: '#000000' },
  };
  let temaActual = 'clasico';

  function aplicarTema(nombre) {
    const t = TEMAS[nombre] || TEMAS.clasico;
    temaActual = TEMAS[nombre] ? nombre : 'clasico';
    const r = document.documentElement.style;
    r.setProperty('--fondo', t.fondo);
    r.setProperty('--texto', t.texto);
    r.setProperty('--cursor', t.cursor);
    r.setProperty('--seleccion', t.seleccion);
    r.setProperty('--barra', t.barra);
    r.setProperty('--negrita', t.negrita);
    t.ansi.forEach((c, i) => r.setProperty(`--c${i}`, c));
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t.fondo);
    try {
      localStorage.setItem('tc-tema', temaActual);
    } catch (e) {
      /* sin almacenamiento */
    }
  }

  function cambiarLetra(px) {
    document.documentElement.style.setProperty('--letra', px + 'px');
    try {
      localStorage.setItem('tc-letra', String(px));
    } catch (e) {
      /* nada */
    }
    if (TC.terminal) TC.terminal._anchoLetra = null;
  }

  TC.TEMAS = TEMAS;
  TC.aplicarTema = aplicarTema;
  TC.cambiarLetra = cambiarLetra;
  TC.temaActual = () => temaActual;

  // ---------- terminal ----------
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  class Terminal {
    constructor(raiz) {
      this.raiz = raiz;
      this.salida = document.createElement('div');
      this.salida.className = 'salida';
      raiz.appendChild(this.salida);

      this.captura = document.createElement('textarea');
      this.captura.className = 'captura';
      this.captura.setAttribute('autocapitalize', 'off');
      this.captura.setAttribute('autocomplete', 'off');
      this.captura.setAttribute('autocorrect', 'off');
      this.captura.setAttribute('spellcheck', 'false');
      this.captura.setAttribute('aria-label', 'Entrada del terminal');
      document.body.appendChild(this.captura);

      this.linea = null;
      this.estilo = { fg: null, bg: null, negrita: false, inverso: false, subrayado: false };
      this.leyendo = false;
      this.enModal = false;
      this.historial = [];
      this.pendientes = [];
      this.alCompletar = null;
      this.alInterrumpir = null;
      this._anchoLetra = null;
      this._nuevaLinea();

      this.captura.addEventListener('keydown', (e) => this._tecla(e));
      this.captura.addEventListener('input', () => this._alEscribir());
      this.captura.addEventListener('keyup', () => this._sincronizar());
      this.captura.addEventListener('select', () => this._sincronizar());
      raiz.addEventListener('mouseup', () => {
        if (!String(window.getSelection())) this.enfocar();
      });
      window.addEventListener('focus', () => this.enfocar());
      window.addEventListener('resize', () => {
        this._anchoLetra = null;
        this._bajar();
      });
    }

    enfocar() {
      if (this.enModal) return;
      this.captura.focus({ preventScroll: true });
    }

    // ---------- salida ----------
    _nuevaLinea() {
      this.linea = document.createElement('div');
      this.linea.className = 'linea';
      this.salida.appendChild(this.linea);
      const sobra = this.salida.childElementCount - 5000;
      if (sobra > 0) for (let i = 0; i < sobra + 500; i++) this.salida.firstElementChild.remove();
    }

    _añadirTexto(txt) {
      if (!txt) return;
      const e = this.estilo;
      const destino = this._entradaSpan && this._entradaSpan.parentNode === this.linea ? this._entradaSpan : null;
      let nodo;
      if (!e.fg && !e.bg && !e.negrita && !e.inverso && !e.subrayado) nodo = document.createTextNode(txt);
      else {
        nodo = document.createElement('span');
        const clases = [];
        let fg = e.fg;
        let bg = e.bg;
        if (e.inverso) {
          clases.push('inv');
          [fg, bg] = [bg, fg];
        }
        if (fg !== null) clases.push('f' + fg);
        if (bg !== null) clases.push('b' + bg);
        if (e.negrita) clases.push('neg');
        if (e.subrayado) clases.push('sub');
        nodo.className = clases.join(' ');
        nodo.textContent = txt;
      }
      this.linea.insertBefore(nodo, destino);
    }

    _sgr(codigos) {
      const e = this.estilo;
      const cs = codigos === '' ? [0] : codigos.split(';').map(Number);
      for (let i = 0; i < cs.length; i++) {
        const c = cs[i];
        if (c === 0) Object.assign(e, { fg: null, bg: null, negrita: false, inverso: false, subrayado: false });
        else if (c === 1) e.negrita = true;
        else if (c === 4) e.subrayado = true;
        else if (c === 7) e.inverso = true;
        else if (c === 22) e.negrita = false;
        else if (c === 24) e.subrayado = false;
        else if (c === 27) e.inverso = false;
        else if (c >= 30 && c <= 37) e.fg = c - 30;
        else if (c >= 90 && c <= 97) e.fg = c - 90;
        else if (c === 39) e.fg = null;
        else if (c >= 40 && c <= 47) e.bg = c - 40;
        else if (c === 49) e.bg = null;
        else if ((c === 38 || c === 48) && cs[i + 1] === 5) i += 2;
        else if ((c === 38 || c === 48) && cs[i + 1] === 2) i += 4;
      }
    }

    escribir(texto) {
      texto = String(texto);
      const re = /\x1b\[([0-9;]*)([A-Za-z])/g;
      let ultimo = 0;
      let m;
      const trozo = (t) => {
        const partes = t.replace(/\r\n/g, '\n').split('\n');
        partes.forEach((p, i) => {
          if (i > 0) this._nuevaLinea();
          this._añadirTexto(p.replace(/\r/g, ''));
        });
      };
      while ((m = re.exec(texto))) {
        trozo(texto.slice(ultimo, m.index));
        if (m[2] === 'm') this._sgr(m[1]);
        else if (m[2] === 'J' && m[1] === '2') this.limpiar();
        ultimo = re.lastIndex;
      }
      trozo(texto.slice(ultimo).replace(/\x1b/g, ''));
      this._bajar();
    }

    limpiar() {
      const entrada = this.leyendo ? this._entradaSpan : null;
      const prompt = this.leyendo ? this._prompt : null;
      this.salida.textContent = '';
      this._nuevaLinea();
      if (entrada) {
        this.escribir(prompt);
        this.linea.appendChild(entrada);
        this._pintarEntrada();
      }
    }

    _bajar() {
      this.raiz.scrollTop = this.raiz.scrollHeight;
    }

    anchoLetra() {
      if (!this._anchoLetra) {
        const s = document.createElement('span');
        s.textContent = 'M'.repeat(100);
        s.style.visibility = 'hidden';
        s.style.position = 'absolute';
        this.salida.appendChild(s);
        this._anchoLetra = s.getBoundingClientRect().width / 100 || 8;
        s.remove();
      }
      return this._anchoLetra;
    }

    columnas() {
      const estilo = getComputedStyle(this.salida);
      const util = this.salida.clientWidth - parseFloat(estilo.paddingLeft) - parseFloat(estilo.paddingRight);
      return Math.max(20, Math.floor(util / this.anchoLetra()));
    }

    // ---------- entrada ----------
    // Devuelve la línea escrita, null con Ctrl+C o false con Ctrl+D en una línea vacía.
    // opciones.historial: historial propio (p. ej. el de Python)
    leerLinea(prompt, opciones) {
      this._hist = (opciones && opciones.historial) || this.historial;
      this._prompt = prompt;
      this.escribir(prompt);
      if (this.pendientes.length) {
        const l = this.pendientes.shift();
        this.escribir(l + '\n');
        return Promise.resolve(l);
      }
      this._entradaSpan = document.createElement('span');
      this._entradaSpan.className = 'entrada';
      this.linea.appendChild(this._entradaSpan);
      this.captura.value = '';
      this.indiceHist = this._hist.length;
      this.borrador = '';
      this.leyendo = true;
      this._pintarEntrada();
      this.enfocar();
      return new Promise((res) => (this._resolver = res));
    }

    _sincronizar() {
      if (!this.leyendo) return;
      this._pintarEntrada();
    }

    _alEscribir() {
      if (!this.leyendo) {
        this.captura.value = '';
        return;
      }
      const v = this.captura.value;
      if (v.includes('\n')) {
        const ls = v.split(/\r?\n/);
        this.captura.value = ls.shift();
        this.pendientes.push(...ls.filter((l, i) => l !== '' || i < ls.length - 1).filter((l) => l.trim() !== ''));
        this._terminar(this.captura.value);
        return;
      }
      this._pintarEntrada();
    }

    _pintarEntrada() {
      if (!this._entradaSpan) return;
      const v = this.captura.value;
      const c = this.captura.selectionStart;
      const car = v[c] || ' ';
      this._entradaSpan.innerHTML = esc(v.slice(0, c)) + '<span class="cursor">' + esc(car) + '</span>' + esc(v.slice(c + 1));
      this._bajar();
    }

    _poner(valor, cursor) {
      this.captura.value = valor;
      const c = cursor === undefined ? valor.length : cursor;
      this.captura.setSelectionRange(c, c);
      this._pintarEntrada();
    }

    _terminar(linea, resultado) {
      this.leyendo = false;
      if (this._entradaSpan) {
        this._entradaSpan.textContent = linea;
        this._entradaSpan.className = '';
        this._entradaSpan = null;
      }
      if (resultado !== false) this.escribir('\n'); // con Ctrl+D no se salta de línea, como en Linux
      this.captura.value = '';
      const r = this._resolver;
      this._resolver = null;
      if (r) r(resultado !== undefined ? resultado : linea);
    }

    escribirImagen(bytes) {
      const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
      if (this.linea.textContent !== '') this._nuevaLinea();
      const img = document.createElement('img');
      img.className = 'grafico';
      img.src = url;
      img.alt = 'Gráfico de Python';
      img.addEventListener('load', () => this._bajar());
      this.linea.appendChild(img);
      this._nuevaLinea();
      this._bajar();
    }

    async _tecla(e) {
      if (this.enModal) return;
      const ctrl = e.ctrlKey && !e.altKey && !e.metaKey;
      const k = e.key;

      if (!this.leyendo) {
        if (ctrl && (k === 'c' || k === 'C')) {
          e.preventDefault();
          if (this.alInterrumpir) this.alInterrumpir();
        } else if (ctrl && (k === 'r' || k === 'l')) e.preventDefault();
        return;
      }

      if (k === 'Enter') {
        e.preventDefault();
        this._terminar(this.captura.value);
        return;
      }
      if (k === 'ArrowUp' || k === 'ArrowDown') {
        e.preventDefault();
        const h = this._hist;
        if (k === 'ArrowUp' && this.indiceHist > 0) {
          if (this.indiceHist === h.length) this.borrador = this.captura.value;
          this.indiceHist--;
          this._poner(h[this.indiceHist]);
        } else if (k === 'ArrowDown' && this.indiceHist < h.length) {
          this.indiceHist++;
          this._poner(this.indiceHist === h.length ? this.borrador : h[this.indiceHist]);
        }
        return;
      }
      if (k === 'Tab') {
        e.preventDefault();
        if (!this.alCompletar) return;
        const v = this.captura.value;
        const c = this.captura.selectionStart;
        const r = await this.alCompletar(v, c);
        if (!this.leyendo || this.captura.value !== v) return;
        if (r && r.buffer !== undefined) this._poner(r.buffer, r.cursor);
        else if (r && r.lista) {
          const span = this._entradaSpan;
          span.replaceWith(document.createTextNode(v));
          this.escribir('\n');
          const ancho = this.columnas();
          const largo = Math.max(...r.lista.map((x) => x.length)) + 2;
          const cols = Math.max(1, Math.floor(ancho / largo));
          const filas = Math.ceil(r.lista.length / cols);
          let s = '';
          for (let f = 0; f < filas; f++) {
            for (let col = 0; col < cols; col++) {
              const i = col * filas + f;
              if (i < r.lista.length) s += r.lista[i].padEnd(largo);
            }
            s = s.trimEnd() + '\n';
          }
          this.escribir(s);
          this.escribir(this._prompt);
          this.linea.appendChild(span);
          this._poner(v, c);
        }
        return;
      }
      if (ctrl) {
        const v = this.captura.value;
        const c = this.captura.selectionStart;
        switch (k.toLowerCase()) {
          case 'c': {
            if (this.captura.selectionStart !== this.captura.selectionEnd) return; // copiar selección
            e.preventDefault();
            const span = this._entradaSpan;
            span.textContent = v;
            span.className = '';
            this._entradaSpan = null;
            this.escribir('^C\n');
            this.leyendo = false;
            this.captura.value = '';
            const r = this._resolver;
            this._resolver = null;
            r(null);
            return;
          }
          case 'l':
            e.preventDefault();
            this.limpiar();
            return;
          case 'u':
            e.preventDefault();
            this._poner(v.slice(c), 0);
            return;
          case 'k':
            e.preventDefault();
            this._poner(v.slice(0, c), c);
            return;
          case 'a':
            e.preventDefault();
            this._poner(v, 0);
            return;
          case 'e':
            e.preventDefault();
            this._poner(v, v.length);
            return;
          case 'd':
            e.preventDefault();
            if (v === '') this._terminar('', false); // fin de entrada
            return;
          case 'r':
          case 's':
          case 'o':
          case 'p':
          case 'f':
          case 'g':
          case 'h':
            e.preventDefault();
            return;
        }
      }
      setTimeout(() => this._sincronizar(), 0);
    }
  }

  TC.Terminal = Terminal;
})();
