// Editor nano y paginador less
(function () {
  'use strict';
  const TC = (window.TC = window.TC || {});
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  function el(tag, clase, padre) {
    const e = document.createElement(tag);
    if (clase) e.className = clase;
    if (padre) padre.appendChild(e);
    return e;
  }

  function contarLineas(t) {
    if (!t) return 0;
    const n = t.split('\n').length;
    return t.endsWith('\n') ? n - 1 : n;
  }

  const AYUDA_NANO = `Ayuda del editor nano

Escribe directamente para editar. Los atajos de la parte de abajo
se usan con la tecla Ctrl (^ significa Ctrl). Por ejemplo, ^O es Ctrl+O.

  ^O   Guardar (pregunta el nombre del archivo)
  ^S   Guardar sin preguntar
  ^X   Salir (pregunta si quieres guardar los cambios)
  ^F   Buscar texto (también ^W si el navegador lo permite)
  ^R   Buscar y reemplazar todas las coincidencias
  ^K   Cortar la línea actual (o lo seleccionado)
  ^U   Pegar lo último que se cortó con ^K
  ^T   Ir a un número de línea
  ^C   Ver la posición del cursor
  ^A   Ir al principio de la línea
  ^E   Ir al final de la línea
  ^Z   Deshacer          ^Y   Rehacer
  ^G   Esta ayuda

También puedes seleccionar con el ratón o Mayús+flechas, y copiar
y pegar con Ctrl+Mayús+C / Ctrl+V.

Pulsa cualquier tecla para volver al texto.`;

  TC.nano = function (ctx, rutaInicial, nombreInicial) {
    const term = ctx.term;
    const fs = ctx.fs;
    return new Promise(async (resolver) => {
      let rutaActual = rutaInicial;
      let nombre = nombreInicial;
      let texto = '';
      let mensajeInicial = '';
      let dos = false;
      if (rutaActual && (await fs.existe(rutaActual))) {
        try {
          const b = await fs.leer(rutaActual);
          texto = TC.texto.decodificar(b);
          if (texto.includes('\r\n')) {
            dos = true;
            texto = texto.replace(/\r\n/g, '\n');
          }
          mensajeInicial = b.includes(0) ? '[ Aviso: parece un archivo binario; guardarlo puede estropearlo ]' : `[ Leídas ${contarLineas(texto)} líneas${dos ? ' (formato DOS)' : ''} ]`;
        } catch (e) {
          mensajeInicial = `[ Error al leer ${nombre}: ${e.message} ]`;
        }
      } else if (rutaActual) mensajeInicial = '[ Fichero nuevo ]';

      // ---------- interfaz ----------
      const raiz = el('div', 'nano modal', document.body);
      const cab = el('div', 'nano-cabecera inv', raiz);
      const cabIzq = el('span', '', cab);
      cabIzq.textContent = '  nano';
      const cabTitulo = el('span', 'nano-titulo', cab);
      const cabMod = el('span', 'nano-mod', cab);
      const ta = el('textarea', 'nano-texto', raiz);
      ta.setAttribute('wrap', 'off');
      ta.setAttribute('spellcheck', 'false');
      ta.setAttribute('autocapitalize', 'off');
      ta.setAttribute('autocomplete', 'off');
      const ayuda = el('pre', 'nano-ayuda', raiz);
      ayuda.hidden = true;
      ayuda.tabIndex = 0;
      ayuda.textContent = AYUDA_NANO;
      const estado = el('div', 'nano-estado', raiz);
      const mensaje = el('span', 'inv', estado);
      const pregunta = el('div', 'nano-pregunta inv', raiz);
      pregunta.hidden = true;
      const etiqueta = el('span', '', pregunta);
      const entrada = el('input', '', pregunta);
      entrada.setAttribute('spellcheck', 'false');
      entrada.setAttribute('autocomplete', 'off');
      const atajos = el('div', 'nano-atajos', raiz);
      atajos.innerHTML = [
        ['^G', 'Ayuda'], ['^O', 'Guardar'], ['^F', 'Buscar'], ['^K', 'Cortar'], ['^T', 'Ir a línea'], ['^C', 'Posición'],
        ['^X', 'Salir'], ['^S', 'Guardar ya'], ['^R', 'Reemplazar'], ['^U', 'Pegar'], ['^Z', 'Deshacer'], ['^Y', 'Rehacer'],
      ].map(([k, d]) => `<span><span class="inv">${k}</span> ${d}</span>`).join('');

      ta.value = texto;
      let modificado = false;
      let cortado = '';
      let ultimoFueCorte = false;
      let ultimaBusqueda = '';
      let ocupado = false;
      let teclasDesdeMensaje = 0;

      const cabecera = () => {
        cabTitulo.textContent = nombre ? `Archivo: ${nombre}` : 'Nuevo búfer';
        cabMod.textContent = modificado ? 'Modificado  ' : '';
      };
      const avisar = (t) => {
        mensaje.textContent = t;
        mensaje.style.visibility = t ? 'visible' : 'hidden';
        teclasDesdeMensaje = 0;
      };
      cabecera();
      avisar(mensajeInicial);

      term.enModal = true;
      term.captura.blur();
      ta.focus();
      ta.setSelectionRange(0, 0);
      ta.scrollTop = 0;

      ta.addEventListener('input', () => {
        if (!modificado) {
          modificado = true;
          cabecera();
        }
      });

      // ---------- utilidades ----------
      const alturaLinea = () => parseFloat(getComputedStyle(ta).lineHeight) || 18;
      const lineaDe = (pos) => ta.value.slice(0, pos).split('\n').length;
      const mostrarPos = (pos) => {
        const lh = alturaLinea();
        const l = lineaDe(pos) - 1;
        const visibles = Math.floor(ta.clientHeight / lh);
        const arriba = ta.scrollTop / lh;
        if (l < arriba || l >= arriba + visibles - 1) ta.scrollTop = Math.max(0, (l - Math.floor(visibles / 2)) * lh);
        const lineaIni = ta.value.lastIndexOf('\n', pos - 1) + 1;
        const col = pos - lineaIni;
        const ancho = term.anchoLetra();
        const x = col * ancho;
        if (x < ta.scrollLeft || x > ta.scrollLeft + ta.clientWidth - ancho * 2) ta.scrollLeft = Math.max(0, x - ta.clientWidth / 2);
      };

      const insertar = (t) => {
        ta.focus();
        if (!document.execCommand('insertText', false, t)) {
          ta.setRangeText(t, ta.selectionStart, ta.selectionEnd, 'end');
          ta.dispatchEvent(new Event('input'));
        }
      };

      const preguntar = (texto, inicial) =>
        new Promise((res) => {
          ocupado = true;
          etiqueta.textContent = texto;
          entrada.value = inicial || '';
          pregunta.hidden = false;
          estado.hidden = true;
          entrada.focus();
          entrada.setSelectionRange(entrada.value.length, entrada.value.length);
          const fin = (v) => {
            entrada.removeEventListener('keydown', tecla);
            pregunta.hidden = true;
            estado.hidden = false;
            ocupado = false;
            ta.focus();
            res(v);
          };
          const tecla = (e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              fin(entrada.value);
            } else if (e.key === 'Escape' || (e.ctrlKey && e.key.toLowerCase() === 'c')) {
              e.preventDefault();
              fin(null);
            }
          };
          entrada.addEventListener('keydown', tecla);
        });

      const preguntarSN = (texto) =>
        new Promise((res) => {
          ocupado = true;
          etiqueta.textContent = texto + '   S Sí   N No   ^C Cancelar ';
          entrada.value = '';
          pregunta.hidden = false;
          estado.hidden = true;
          entrada.focus();
          const fin = (v) => {
            entrada.removeEventListener('keydown', tecla);
            pregunta.hidden = true;
            estado.hidden = false;
            ocupado = false;
            ta.focus();
            res(v);
          };
          const tecla = (e) => {
            e.preventDefault();
            const k = e.key.toLowerCase();
            if (k === 's' || k === 'y') fin('s');
            else if (k === 'n') fin('n');
            else if (k === 'escape' || (e.ctrlKey && k === 'c')) fin(null);
          };
          entrada.addEventListener('keydown', tecla);
        });

      // ---------- acciones ----------
      async function guardar(pedirNombre) {
        if (pedirNombre || !rutaActual) {
          const r = await preguntar('Nombre del fichero a escribir: ', nombre);
          if (r === null || !r.trim()) {
            avisar('[ Cancelado ]');
            return false;
          }
          const nuevaRuta = ctx.resolver(r.trim());
          if (await fs.esDir(nuevaRuta)) {
            avisar(`[ «${r}» es un directorio ]`);
            return false;
          }
          nombre = r.trim();
          rutaActual = nuevaRuta;
        }
        let contenido = ta.value;
        if (contenido && !contenido.endsWith('\n')) contenido += '\n';
        if (dos) contenido = contenido.replace(/\n/g, '\r\n');
        try {
          await fs.escribir(rutaActual, contenido);
        } catch (e) {
          avisar(`[ Error al escribir ${nombre}: ${e.message} ]`);
          return false;
        }
        modificado = false;
        cabecera();
        avisar(`[ Escritas ${contarLineas(ta.value)} líneas ]`);
        return true;
      }

      async function salir() {
        if (modificado) {
          const r = await preguntarSN('¿Guardar el búfer modificado?');
          if (r === null) {
            avisar('[ Cancelado ]');
            return;
          }
          if (r === 's' && !(await guardar(true))) return;
        }
        cerrar();
      }

      function cerrar() {
        document.removeEventListener('keydown', teclaAyuda, true);
        raiz.remove();
        term.enModal = false;
        term.enfocar();
        resolver();
      }

      function buscarDesde(t, desde) {
        const v = ta.value.toLowerCase();
        const tl = t.toLowerCase();
        let i = v.indexOf(tl, desde);
        let vuelta = false;
        if (i < 0) {
          i = v.indexOf(tl, 0);
          vuelta = i >= 0;
        }
        if (i < 0) {
          avisar(`[ «${t}» no encontrado ]`);
          return;
        }
        const unica = i === ta.selectionStart && ta.selectionEnd - ta.selectionStart === t.length;
        ta.setSelectionRange(i, i + t.length);
        mostrarPos(i);
        avisar(unica ? '[ Esta es la única coincidencia ]' : vuelta ? '[ Se ha vuelto al principio ]' : '');
      }

      async function buscar() {
        const r = await preguntar(ultimaBusqueda ? `Buscar [${ultimaBusqueda}]: ` : 'Buscar: ', '');
        if (r === null) {
          avisar('[ Cancelado ]');
          return;
        }
        const t = r || ultimaBusqueda;
        if (!t) {
          avisar('[ Cancelado ]');
          return;
        }
        ultimaBusqueda = t;
        buscarDesde(t, ta.selectionEnd);
      }

      async function reemplazar() {
        const b = await preguntar(ultimaBusqueda ? `Buscar (para reemplazar) [${ultimaBusqueda}]: ` : 'Buscar (para reemplazar): ', '');
        if (b === null) return avisar('[ Cancelado ]');
        const t = b || ultimaBusqueda;
        if (!t) return avisar('[ Cancelado ]');
        ultimaBusqueda = t;
        const con = await preguntar('Reemplazar con: ', '');
        if (con === null) return avisar('[ Cancelado ]');
        const re = new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
        const n = (ta.value.match(re) || []).length;
        if (!n) return avisar(`[ «${t}» no encontrado ]`);
        const pos = ta.selectionStart;
        const nuevo = ta.value.replace(re, () => con);
        ta.focus();
        ta.select();
        insertar(nuevo);
        const p = Math.min(pos, nuevo.length);
        ta.setSelectionRange(p, p);
        mostrarPos(p);
        avisar(`[ Reemplazadas ${n} ${n === 1 ? 'ocurrencia' : 'ocurrencias'} ]`);
      }

      function cortar() {
        const v = ta.value;
        let ini = ta.selectionStart;
        let fin = ta.selectionEnd;
        if (ini === fin) {
          ini = v.lastIndexOf('\n', ini - 1) + 1;
          const f = v.indexOf('\n', fin);
          fin = f < 0 ? v.length : f + 1;
        }
        let t = v.slice(ini, fin);
        if (!t) return;
        if (!t.endsWith('\n') && ta.selectionStart === ta.selectionEnd) {
          t += '\n';
          if (ini > 0) ini--;
        }
        cortado = ultimoFueCorte ? cortado + t : t;
        ultimoFueCorte = true;
        ta.setSelectionRange(ini, fin);
        insertar('');
      }

      function pegar() {
        if (!cortado) return avisar('[ No hay nada cortado ]');
        const s = ta.selectionStart;
        const v = ta.value;
        const inicioLinea = v.lastIndexOf('\n', s - 1) + 1;
        ta.setSelectionRange(inicioLinea, inicioLinea);
        insertar(cortado);
      }

      async function irALinea() {
        const r = await preguntar('Ir a línea: ', '');
        if (r === null || !r.trim()) return avisar('[ Cancelado ]');
        const n = parseInt(r, 10);
        if (!(n > 0)) return avisar('[ Número de línea no válido ]');
        const ls = ta.value.split('\n');
        const l = Math.min(n, ls.length);
        let pos = 0;
        for (let i = 0; i < l - 1; i++) pos += ls[i].length + 1;
        ta.setSelectionRange(pos, pos);
        mostrarPos(pos);
        avisar('');
      }

      function posicion() {
        const v = ta.value;
        const pos = ta.selectionStart;
        const ls = v.split('\n');
        const l = lineaDe(pos);
        const ini = v.lastIndexOf('\n', pos - 1) + 1;
        const col = pos - ini + 1;
        const largo = ls[l - 1].length + 1;
        const pct = (a, b) => Math.round((a / Math.max(1, b)) * 100);
        avisar(`[ línea ${l}/${ls.length} (${pct(l, ls.length)}%), col ${col}/${largo} (${pct(col, largo)}%), car ${pos}/${v.length} (${pct(pos, v.length)}%) ]`);
      }

      function teclaAyuda(e) {
        if (ayuda.hidden) return;
        e.preventDefault();
        e.stopPropagation();
        ayuda.hidden = true;
        ta.hidden = false;
        ta.focus();
      }

      function mostrarAyuda() {
        ta.hidden = true;
        ayuda.hidden = false;
        ayuda.focus();
      }
      document.addEventListener('keydown', teclaAyuda, true);

      ta.addEventListener('keydown', async (e) => {
        if (ocupado) {
          e.preventDefault();
          return;
        }
        if (++teclasDesdeMensaje > 1 && mensaje.textContent) avisar('');
        const ctrl = e.ctrlKey && !e.altKey && !e.metaKey;
        const k = e.key.toLowerCase();
        if (!(ctrl && k === 'k')) ultimoFueCorte = false;
        if (e.key === 'Tab' && !ctrl && !e.shiftKey) {
          e.preventDefault();
          insertar('\t');
          return;
        }
        if (!ctrl || e.shiftKey) return;
        const acciones = {
          o: () => guardar(true),
          s: () => guardar(false),
          x: salir,
          f: buscar,
          w: buscar,
          r: reemplazar,
          k: cortar,
          u: pegar,
          t: irALinea,
          g: mostrarAyuda,
          a: () => {
            const p = ta.value.lastIndexOf('\n', ta.selectionStart - 1) + 1;
            ta.setSelectionRange(p, p);
          },
          e: () => {
            let p = ta.value.indexOf('\n', ta.selectionStart);
            if (p < 0) p = ta.value.length;
            ta.setSelectionRange(p, p);
          },
          c: posicion,
          l: () => {},
          d: () => {},
          h: () => {},
          p: () => {},
          n: () => {},
          b: () => {},
        };
        if (k === 'c' && ta.selectionStart !== ta.selectionEnd) return; // copiar lo seleccionado
        if (acciones[k]) {
          e.preventDefault();
          await acciones[k]();
        }
      });
    });
  };

  // =====================================================================
  // Paginador (less / more / man)
  // =====================================================================
  TC.paginador = function (term, texto, titulo) {
    return new Promise((resolver) => {
      const ls = texto.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split('\n');
      if (ls.length > 1 && ls[ls.length - 1] === '') ls.pop();

      const raiz = el('div', 'paginador modal', document.body);
      raiz.tabIndex = 0;
      const cont = el('pre', 'pag-contenido', raiz);
      const estado = el('div', 'pag-estado', raiz);
      const est = el('span', 'inv', estado);
      const entrada = el('input', 'pag-entrada', estado);
      entrada.hidden = true;
      entrada.setAttribute('spellcheck', 'false');

      let busqueda = '';
      const pintar = () => {
        if (!busqueda) {
          cont.textContent = ls.join('\n');
          return;
        }
        const re = new RegExp(busqueda.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
        cont.innerHTML = ls.map((l) => esc(l).replace(re, (m) => `<mark>${m}</mark>`)).join('\n');
      };
      pintar();

      const lh = () => parseFloat(getComputedStyle(cont).lineHeight) || 18;
      const pagina = () => Math.max(1, Math.floor(cont.clientHeight / lh()) - 1) * lh();
      const lineaArriba = () => Math.round(cont.scrollTop / lh());
      const actualizar = (msg) => {
        if (msg) {
          est.textContent = msg;
          return;
        }
        const fin = cont.scrollTop + cont.clientHeight >= cont.scrollHeight - 2;
        const pct = Math.round(((cont.scrollTop + cont.clientHeight) / Math.max(1, cont.scrollHeight)) * 100);
        est.textContent = (titulo ? titulo + ' ' : '') + (fin ? '(FIN)' : `${Math.min(100, pct)}%`) + '  — q para salir, / para buscar';
      };
      cont.addEventListener('scroll', () => actualizar());

      term.enModal = true;
      term.captura.blur();
      raiz.focus();
      requestAnimationFrame(() => actualizar());

      const buscarSig = (atras) => {
        if (!busqueda) return;
        const t = busqueda.toLowerCase();
        const actual = lineaArriba();
        let i = -1;
        if (!atras) {
          for (let k = actual + 1; k < ls.length; k++) if (ls[k].toLowerCase().includes(t)) { i = k; break; }
        } else {
          for (let k = actual - 1; k >= 0; k--) if (ls[k].toLowerCase().includes(t)) { i = k; break; }
        }
        if (i < 0) {
          // también vale si la primera coincidencia está en la línea de arriba del todo
          if (!atras && actual === 0 && ls[0].toLowerCase().includes(t)) i = 0;
          else return actualizar('Patrón no encontrado  (pulsa una tecla)');
        }
        cont.scrollTop = i * lh();
        actualizar();
      };

      entrada.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          entrada.hidden = true;
          est.hidden = false;
          if (entrada.value) busqueda = entrada.value;
          pintar();
          raiz.focus();
          buscarSig(false);
        } else if (e.key === 'Escape') {
          entrada.hidden = true;
          est.hidden = false;
          raiz.focus();
          actualizar();
        }
      });

      const cerrar = () => {
        raiz.remove();
        term.enModal = false;
        term.enfocar();
        resolver();
      };

      raiz.addEventListener('keydown', (e) => {
        if (e.target === entrada) return;
        const k = e.key;
        const mover = (d) => {
          e.preventDefault();
          cont.scrollTop += d;
          actualizar();
        };
        if (e.ctrlKey && k.toLowerCase() === 'c') {
          e.preventDefault();
          return cerrar();
        }
        if (e.ctrlKey || e.altKey) return;
        switch (k) {
          case 'q':
          case 'Q':
          case 'Escape':
            e.preventDefault();
            return cerrar();
          case 'ArrowDown':
          case 'j':
          case 'Enter':
          case 'e':
            return mover(lh());
          case 'ArrowUp':
          case 'k':
          case 'y':
            return mover(-lh());
          case ' ':
          case 'PageDown':
          case 'f':
            return mover(pagina());
          case 'PageUp':
          case 'b':
            return mover(-pagina());
          case 'd':
            return mover(pagina() / 2);
          case 'u':
            return mover(-pagina() / 2);
          case 'g':
          case 'Home':
          case '<':
            e.preventDefault();
            cont.scrollTop = 0;
            return actualizar();
          case 'G':
          case 'End':
          case '>':
            e.preventDefault();
            cont.scrollTop = cont.scrollHeight;
            return actualizar();
          case '/':
            e.preventDefault();
            est.hidden = true;
            entrada.hidden = false;
            entrada.value = '';
            entrada.focus();
            return;
          case 'n':
            e.preventDefault();
            return buscarSig(false);
          case 'N':
            e.preventDefault();
            return buscarSig(true);
          case 'h':
          case 'H':
            e.preventDefault();
            return actualizar('Flechas/j/k: línea · Espacio/b: página · g/G: inicio/fin · /texto: buscar · n/N: siguiente/anterior · q: salir');
        }
      });
      raiz.addEventListener('mousedown', () => setTimeout(() => raiz.focus(), 0));
    });
  };
})();
