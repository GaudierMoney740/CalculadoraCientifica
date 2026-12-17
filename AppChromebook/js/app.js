// Arranque de la aplicación
(function () {
  'use strict';
  const TC = window.TC;

  const LEEME = `¡Bienvenido/a al Terminal para Chromebook!

Este terminal imita a la consola de Linux. Todo lo que hagas aquí se guarda
en el propio navegador, salvo en las carpetas reales que conectes en /mnt.

PRIMEROS PASOS
  ls              ver qué hay en la carpeta actual
  cd Documentos   entrar en una carpeta
  cd ..           volver a la carpeta de arriba
  cat LEEME.txt   ver el contenido de un archivo
  nano notas.txt  crear o editar un archivo (Ctrl+O guarda, Ctrl+X sale)
  help            ver todas las órdenes
  man ls          manual de una orden

PYTHON
  python          modo interactivo >>> (sal con exit() o Ctrl+D)
  nano hola.py    escribe un programa...
  python hola.py  ...y ejecútalo
  pip install X   instala librerías (numpy, pandas, matplotlib...)

TUS ARCHIVOS DEL CHROMEBOOK
  mount           elige una carpeta del Chromebook; aparecerá en /mnt
  importar        copia archivos del Chromebook aquí
  exportar f.txt  descarga un archivo a tu carpeta Descargas

TRUCOS
  Tab             completa nombres de archivos y órdenes
  Flecha arriba   recupera órdenes anteriores
  Ctrl+C          cancela lo que se está escribiendo o ejecutando
  ls | grep txt   la | pasa el resultado de una orden a otra
  echo hola > a   el > guarda el resultado en un archivo
`;

  const BASHRC = `# ~/.bashrc: se ejecuta cada vez que se abre el terminal.
# Aquí puedes poner tus alias y variables. Edítalo con: nano ~/.bashrc

alias ll='ls -l'
alias la='ls -A'
alias l='ls -lA'
alias ..='cd ..'
`;

  const EJEMPLO = `manzana
pera
plátano
manzana
uva
kiwi
pera
naranja
`;

  const SALUDO = `#!/bin/bash
# Script de ejemplo. Ejecútalo con:  sh saludo.sh TuNombre
echo "Hola, $1. Hoy es:"
date +"%A, %e de %B de %Y"
echo "Estás en: $PWD"
`;

  async function prepararSistema(vfs, home) {
    const primeraVez = !(await vfs.existe('/home'));
    for (const d of ['/home', home, '/mnt', '/tmp']) {
      if (!(await vfs.existe(d))) await vfs.crearDir(d, true);
    }
    if (primeraVez) {
      await vfs.crearDir(home + '/Documentos', true);
      await vfs.escribir(home + '/LEEME.txt', LEEME);
      await vfs.escribir(home + '/.bashrc', BASHRC);
      await vfs.escribir(home + '/saludo.sh', SALUDO);
      await vfs.escribir(home + '/Documentos/frutas.txt', EJEMPLO);
    }
    return primeraVez;
  }

  function prompt(sh) {
    const e = sh.env;
    let dir = e.PWD;
    if (dir === e.HOME) dir = '~';
    else if (dir.startsWith(e.HOME + '/')) dir = '~' + dir.slice(e.HOME.length);
    return `\x1b[1;32m${e.USER}@${e.HOSTNAME}\x1b[0m:\x1b[1;34m${dir}\x1b[0m$ `;
  }

  // !! y !N del historial
  function expandirHistorial(linea, hist) {
    let error = null;
    const r = linea.replace(/!(!|-?\d+)/g, (m, x, pos) => {
      const antes = linea.slice(0, pos);
      if ((antes.split("'").length - 1) % 2 === 1) return m; // dentro de comillas simples
      let i;
      if (x === '!') i = hist.length - 1;
      else {
        const n = parseInt(x, 10);
        i = n < 0 ? hist.length + n : n - 1;
      }
      if (i < 0 || i >= hist.length) {
        error = m;
        return m;
      }
      return hist[i];
    });
    return { linea: r, error, cambiada: r !== linea };
  }

  async function arrancar() {
    let tema = 'clasico';
    let letra = 15;
    try {
      tema = localStorage.getItem('tc-tema') || tema;
      letra = parseInt(localStorage.getItem('tc-letra'), 10) || letra;
    } catch (e) {
      /* sin almacenamiento */
    }
    TC.aplicarTema(tema);
    TC.cambiarLetra(letra);

    const term = new TC.Terminal(document.getElementById('terminal'));
    TC.terminal = term;

    const vfs = new TC.VFS();
    await vfs.iniciar();
    const sh = new TC.Shell(vfs, term);
    TC.shell = sh;

    try {
      sh.historial = JSON.parse(localStorage.getItem('tc-historial') || '[]');
    } catch (e) {
      sh.historial = [];
    }
    term.historial = sh.historial;
    sh.guardarHistorial = () => {
      try {
        localStorage.setItem('tc-historial', JSON.stringify(sh.historial.slice(-1000)));
      } catch (e) {
        /* nada */
      }
    };

    const primeraVez = await prepararSistema(vfs, sh.env.HOME);
    term.alCompletar = (b, c) => sh.completar(b, c);
    term.alInterrumpir = () => {
      if (!sh.interrumpido) term.escribir('^C\n');
      sh.interrumpido = true;
      if (sh.alInterrumpirExtra) sh.alInterrumpirExtra();
    };

    term.escribir('\x1b[1mTerminal para Chromebook\x1b[0m — escribe \x1b[1;32mhelp\x1b[0m para ver las órdenes');
    term.escribir(primeraVez ? ' y \x1b[1;32mcat LEEME.txt\x1b[0m para empezar.\n\n' : '.\n\n');
    if (!vfs.persistente) {
      term.escribir('\x1b[1;31mAviso:\x1b[0m el navegador no deja guardar datos. Lo que hagas se perderá al cerrar.\n\n');
    }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

    for (const [n, m] of vfs.montajes) {
      if (!(await m.permiso(false))) {
        term.escribir(`La carpeta /mnt/${n} necesita permiso otra vez: escribe \x1b[1;32mmount -r ${n}\x1b[0m\n`);
      }
    }

    // ~/.bashrc
    const bashrc = sh.env.HOME + '/.bashrc';
    try {
      if (await vfs.existe(bashrc)) await sh.ejecutarScript(await vfs.leerTexto(bashrc), []);
    } catch (e) {
      term.escribir(`Error en ~/.bashrc: ${e.message}\n`);
    }
    sh.saliendo = false;
    sh.estado = 0;

    for (;;) {
      if (!(await vfs.esDir(sh.env.PWD))) sh.env.PWD = (await vfs.esDir(sh.env.HOME)) ? sh.env.HOME : '/';
      term.escribir('\x1b[0m');
      let linea = await term.leerLinea(prompt(sh));
      if (linea === null || linea === false) {
        if (linea === null) sh.estado = 130;
        continue;
      }
      if (!linea.trim()) continue;
      if (linea.includes('!')) {
        const r = expandirHistorial(linea, sh.historial);
        if (r.error) {
          term.escribir(`bash: ${r.error}: evento no encontrado\n`);
          continue;
        }
        if (r.cambiada) {
          linea = r.linea;
          term.escribir(linea + '\n');
        }
      }
      if (sh.historial[sh.historial.length - 1] !== linea) {
        sh.historial.push(linea);
        if (sh.historial.length > 1000) sh.historial.splice(0, sh.historial.length - 1000);
        sh.guardarHistorial();
      }
      sh.interrumpido = false;
      try {
        await sh.ejecutar(linea);
      } catch (e) {
        console.error(e);
        term.escribir(`\nerror interno: ${e.message}\n`);
      }
      sh.interrumpido = false;
      sh.saliendo = false;
      term.escribir('\x1b[0m');
      if (term.linea.textContent !== '') term.escribir('\n');
    }
  }

  // El service worker guarda la app para usarla sin conexión y añade las cabeceras
  // que permiten a Python usar memoria compartida (input() y Ctrl+C).
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker
      .register('sw.js')
      .then(() => navigator.serviceWorker.ready)
      .then(() => {
        if (!window.crossOriginIsolated && !sessionStorage.getItem('tc-recargado')) {
          sessionStorage.setItem('tc-recargado', '1');
          location.reload();
        }
      })
      .catch(() => {});
  }

  arrancar().catch((e) => {
    console.error(e);
    document.body.insertAdjacentText('beforeend', 'Error al iniciar el terminal: ' + e.message);
  });
})();
