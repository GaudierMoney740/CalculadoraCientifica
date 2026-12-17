// Sistema de archivos virtual: almacenamiento local (IndexedDB) + carpetas reales montadas en /mnt
(function () {
  'use strict';
  const TC = (window.TC = window.TC || {});
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  const MENSAJES = {
    ENOENT: 'No existe el archivo o el directorio',
    EEXIST: 'El archivo ya existe',
    ENOTDIR: 'No es un directorio',
    EISDIR: 'Es un directorio',
    ENOTEMPTY: 'El directorio no está vacío',
    EACCES: 'Permiso denegado',
    EINVAL: 'Argumento inválido',
    EBUSY: 'Dispositivo o recurso ocupado',
    EIO: 'Error de entrada/salida',
  };

  class FsError extends Error {
    constructor(code, detalle) {
      super(detalle || MENSAJES[code] || code);
      this.code = code;
    }
  }

  // ---------- utilidades de rutas ----------
  const ruta = {
    normalizar(p, cwd) {
      if (!p.startsWith('/')) p = (cwd || '/') + '/' + p;
      const out = [];
      for (const s of p.split('/')) {
        if (!s || s === '.') continue;
        if (s === '..') out.pop();
        else out.push(s);
      }
      return '/' + out.join('/');
    },
    partes(p) {
      return p.split('/').filter(Boolean);
    },
    dirname(p) {
      const parts = ruta.partes(p);
      parts.pop();
      return '/' + parts.join('/');
    },
    basename(p) {
      const parts = ruta.partes(p);
      return parts.length ? parts[parts.length - 1] : '/';
    },
    unir(a, b) {
      return a === '/' ? '/' + b : a + '/' + b;
    },
  };

  function aBytes(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    return enc.encode(String(data));
  }

  // ---------- IndexedDB ----------
  function abrirDB() {
    return new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(null);
      setTimeout(() => resolve(null), 4000); // si el navegador no responde, seguimos sin guardar
      let req;
      try {
        req = indexedDB.open('terminal-chromebook', 1);
      } catch (e) {
        return resolve(null);
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('nodos');
        db.createObjectStore('montajes');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
  }

  function idbTodo(db, store) {
    return new Promise((resolve) => {
      const out = [];
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (c) {
          out.push([c.key, c.value]);
          c.continue();
        } else resolve(out);
      };
      req.onerror = () => resolve(out);
    });
  }

  function idbPoner(db, store, key, value) {
    if (!db) return Promise.resolve();
    return new Promise((resolve) => {
      const tx = db.transaction(store, 'readwrite');
      if (value === undefined) tx.objectStore(store).delete(key);
      else tx.objectStore(store).put(value, key);
      tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
    });
  }

  // ---------- almacenamiento local ----------
  class LocalFS {
    constructor() {
      this.nodos = new Map(); // ruta -> {type, data?, mtime}
      this.hijos = new Map(); // ruta dir -> Set(nombres)
      this.db = null;
    }

    async iniciar(db) {
      this.db = db;
      if (db) {
        for (const [k, v] of await idbTodo(db, 'nodos')) this.nodos.set(k, v);
      }
      if (!this.nodos.has('/')) this._poner('/', { type: 'dir', mtime: Date.now() });
      for (const p of this.nodos.keys()) {
        if (p === '/') continue;
        const padre = ruta.dirname(p);
        if (!this.nodos.has(padre)) {
          // nodo huérfano: lo descartamos
          this.nodos.delete(p);
          idbPoner(this.db, 'nodos', p, undefined);
          continue;
        }
        this._hijosDe(padre).add(ruta.basename(p));
      }
    }

    _hijosDe(p) {
      let s = this.hijos.get(p);
      if (!s) this.hijos.set(p, (s = new Set()));
      return s;
    }

    _poner(p, nodo) {
      const nuevo = !this.nodos.has(p);
      this.nodos.set(p, nodo);
      if (nuevo && p !== '/') this._hijosDe(ruta.dirname(p)).add(ruta.basename(p));
      idbPoner(this.db, 'nodos', p, nodo);
    }

    _quitar(p) {
      this.nodos.delete(p);
      this.hijos.delete(p);
      if (p !== '/') {
        const s = this.hijos.get(ruta.dirname(p));
        if (s) s.delete(ruta.basename(p));
      }
      idbPoner(this.db, 'nodos', p, undefined);
    }

    _padreDir(p) {
      const padre = this.nodos.get(ruta.dirname(p));
      if (!padre) throw new FsError('ENOENT');
      if (padre.type !== 'dir') throw new FsError('ENOTDIR');
    }

    async stat(parts) {
      const p = '/' + parts.join('/');
      const n = this.nodos.get(p);
      if (!n) return null;
      return { type: n.type, size: n.type === 'file' ? n.data.length : 0, mtime: n.mtime };
    }

    async listar(parts) {
      const p = '/' + parts.join('/');
      const n = this.nodos.get(p);
      if (!n) throw new FsError('ENOENT');
      if (n.type !== 'dir') throw new FsError('ENOTDIR');
      const out = [];
      for (const nombre of this.hijos.get(p) || []) {
        const h = this.nodos.get(ruta.unir(p, nombre));
        out.push({ name: nombre, type: h.type, size: h.type === 'file' ? h.data.length : 0, mtime: h.mtime });
      }
      return out;
    }

    async leer(parts) {
      const p = '/' + parts.join('/');
      const n = this.nodos.get(p);
      if (!n) throw new FsError('ENOENT');
      if (n.type === 'dir') throw new FsError('EISDIR');
      return n.data;
    }

    async escribir(parts, data) {
      const p = '/' + parts.join('/');
      const n = this.nodos.get(p);
      if (n && n.type === 'dir') throw new FsError('EISDIR');
      if (!n) this._padreDir(p);
      this._poner(p, { type: 'file', data, mtime: Date.now() });
    }

    async crearDir(parts) {
      const p = '/' + parts.join('/');
      if (this.nodos.has(p)) throw new FsError('EEXIST');
      this._padreDir(p);
      this._poner(p, { type: 'dir', mtime: Date.now() });
    }

    async borrar(parts, recursivo) {
      const p = '/' + parts.join('/');
      const n = this.nodos.get(p);
      if (!n) throw new FsError('ENOENT');
      if (n.type === 'dir') {
        const hs = [...(this.hijos.get(p) || [])];
        if (hs.length && !recursivo) throw new FsError('ENOTEMPTY');
        for (const h of hs) await this.borrar([...parts, h], true);
      }
      this._quitar(p);
    }

    async tocar(parts) {
      const p = '/' + parts.join('/');
      const n = this.nodos.get(p);
      if (n) this._poner(p, Object.assign({}, n, { mtime: Date.now() }));
    }

    // Renombrado rápido dentro del almacenamiento local
    async renombrar(desde, hasta) {
      const a = '/' + desde.join('/');
      const b = '/' + hasta.join('/');
      const n = this.nodos.get(a);
      if (!n) throw new FsError('ENOENT');
      if (!this.nodos.has(b)) this._padreDir(b);
      const mover = (origen, destino) => {
        const nodo = this.nodos.get(origen);
        const hs = [...(this.hijos.get(origen) || [])];
        this._poner(destino, nodo);
        for (const h of hs) mover(ruta.unir(origen, h), ruta.unir(destino, h));
        this.nodos.delete(origen);
        this.hijos.delete(origen);
        idbPoner(this.db, 'nodos', origen, undefined);
      };
      mover(a, b);
      const s = this.hijos.get(ruta.dirname(a));
      if (s) s.delete(ruta.basename(a));
    }

    usoBytes() {
      let total = 0;
      for (const n of this.nodos.values()) if (n.type === 'file') total += n.data.length;
      return total;
    }
  }

  // ---------- carpeta real del Chromebook (File System Access API) ----------
  function traducirError(e) {
    if (e instanceof FsError) return e;
    switch (e && e.name) {
      case 'NotFoundError':
        return new FsError('ENOENT');
      case 'TypeMismatchError':
        return new FsError('ENOTDIR');
      case 'NotAllowedError':
      case 'SecurityError':
        return new FsError('EACCES');
      case 'InvalidModificationError':
        return new FsError('ENOTEMPTY');
      case 'NoModificationAllowedError':
        return new FsError('EBUSY', 'El archivo está bloqueado o en uso');
      case 'QuotaExceededError':
        return new FsError('EIO', 'No queda espacio');
      default:
        return new FsError('EIO', (e && e.message) || 'Error de entrada/salida');
    }
  }

  class MountFS {
    constructor(nombre, handle) {
      this.nombre = nombre;
      this.raiz = handle;
    }

    async permiso(pedir) {
      const opts = { mode: 'readwrite' };
      try {
        if ((await this.raiz.queryPermission(opts)) === 'granted') return true;
        if (pedir && (await this.raiz.requestPermission(opts)) === 'granted') return true;
      } catch (e) {
        /* sin permiso */
      }
      return false;
    }

    async _asegurar() {
      if (!(await this.permiso(true)))
        throw new FsError('EACCES', `Sin permiso. Escribe: mount -r ${this.nombre}`);
    }

    async _dir(parts) {
      let h = this.raiz;
      for (const s of parts) h = await h.getDirectoryHandle(s);
      return h;
    }

    async _entrada(parts) {
      if (!parts.length) return this.raiz;
      const padre = await this._dir(parts.slice(0, -1));
      const nombre = parts[parts.length - 1];
      try {
        return await padre.getFileHandle(nombre);
      } catch (e) {
        if (e.name === 'TypeMismatchError') return await padre.getDirectoryHandle(nombre);
        throw e;
      }
    }

    async _envolver(fn) {
      await this._asegurar();
      try {
        return await fn();
      } catch (e) {
        throw traducirError(e);
      }
    }

    async stat(parts) {
      await this._asegurar();
      let h;
      try {
        h = await this._entrada(parts);
      } catch (e) {
        if (e.name === 'NotFoundError' || e.name === 'TypeMismatchError') return null;
        throw traducirError(e);
      }
      if (h.kind === 'directory') return { type: 'dir', size: 0, mtime: null };
      try {
        const f = await h.getFile();
        return { type: 'file', size: f.size, mtime: f.lastModified };
      } catch (e) {
        throw traducirError(e);
      }
    }

    listar(parts) {
      return this._envolver(async () => {
        const dir = await this._dir(parts);
        const out = [];
        for await (const [name, h] of dir.entries()) {
          if (h.kind === 'directory') out.push({ name, type: 'dir', size: 0, mtime: null });
          else {
            let size = 0,
              mtime = null;
            try {
              const f = await h.getFile();
              size = f.size;
              mtime = f.lastModified;
            } catch (e) {
              /* ignorar */
            }
            out.push({ name, type: 'file', size, mtime });
          }
        }
        return out;
      });
    }

    leer(parts) {
      return this._envolver(async () => {
        const h = await this._entrada(parts);
        if (h.kind === 'directory') throw new FsError('EISDIR');
        return new Uint8Array(await (await h.getFile()).arrayBuffer());
      });
    }

    escribir(parts, data) {
      return this._envolver(async () => {
        if (!parts.length) throw new FsError('EISDIR');
        const dir = await this._dir(parts.slice(0, -1));
        let fh;
        try {
          fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
        } catch (e) {
          if (e.name === 'TypeMismatchError') throw new FsError('EISDIR');
          throw e;
        }
        const w = await fh.createWritable();
        await w.write(data);
        await w.close();
      });
    }

    crearDir(parts) {
      return this._envolver(async () => {
        const dir = await this._dir(parts.slice(0, -1));
        const nombre = parts[parts.length - 1];
        let existe = true;
        try {
          await this._entrada(parts);
        } catch (e) {
          existe = false;
        }
        if (existe) throw new FsError('EEXIST');
        await dir.getDirectoryHandle(nombre, { create: true });
      });
    }

    borrar(parts, recursivo) {
      return this._envolver(async () => {
        if (!parts.length) throw new FsError('EBUSY');
        const dir = await this._dir(parts.slice(0, -1));
        await dir.removeEntry(parts[parts.length - 1], { recursive: !!recursivo });
      });
    }

    async tocar() {
      /* no se puede cambiar la fecha sin reescribir el archivo */
    }
  }

  // ---------- fachada ----------
  class VFS {
    constructor() {
      this.local = new LocalFS();
      this.montajes = new Map(); // nombre -> MountFS
      this.db = null;
    }

    async iniciar() {
      this.db = await abrirDB();
      await this.local.iniciar(this.db);
      if (this.db) {
        for (const [nombre, handle] of await idbTodo(this.db, 'montajes')) {
          this.montajes.set(nombre, new MountFS(nombre, handle));
        }
      }
    }

    get persistente() {
      return !!this.db;
    }

    async montar(nombre, handle) {
      this.montajes.set(nombre, new MountFS(nombre, handle));
      await idbPoner(this.db, 'montajes', nombre, handle);
    }

    async desmontar(nombre) {
      this.montajes.delete(nombre);
      await idbPoner(this.db, 'montajes', nombre, undefined);
    }

    _ruta(p) {
      const parts = ruta.partes(p);
      if (parts[0] === 'mnt' && parts.length >= 2 && this.montajes.has(parts[1])) {
        return { fs: this.montajes.get(parts[1]), parts: parts.slice(2), montaje: parts[1] };
      }
      return { fs: this.local, parts, montaje: null };
    }

    async stat(p) {
      const r = this._ruta(p);
      return r.fs.stat(r.parts);
    }

    async existe(p) {
      return !!(await this.stat(p));
    }

    async esDir(p) {
      const s = await this.stat(p);
      return !!s && s.type === 'dir';
    }

    async listar(p) {
      const r = this._ruta(p);
      const lista = await r.fs.listar(r.parts);
      if (!r.montaje && p === '/mnt') {
        for (const nombre of this.montajes.keys()) {
          if (!lista.some((e) => e.name === nombre)) lista.push({ name: nombre, type: 'dir', size: 0, mtime: null });
        }
      }
      return lista.sort((a, b) => a.name.localeCompare(b.name, 'es'));
    }

    async leer(p) {
      const r = this._ruta(p);
      return r.fs.leer(r.parts);
    }

    async leerTexto(p) {
      return dec.decode(await this.leer(p));
    }

    async escribir(p, data, anadir) {
      let bytes = aBytes(data);
      if (anadir) {
        const s = await this.stat(p);
        if (s && s.type === 'file') {
          const prev = await this.leer(p);
          const junto = new Uint8Array(prev.length + bytes.length);
          junto.set(prev, 0);
          junto.set(bytes, prev.length);
          bytes = junto;
        }
      }
      const r = this._ruta(p);
      return r.fs.escribir(r.parts, bytes);
    }

    async crearDir(p, padres) {
      if (padres) {
        const parts = ruta.partes(p);
        let actual = '';
        for (const s of parts) {
          actual += '/' + s;
          const st = await this.stat(actual);
          if (!st) {
            const r = this._ruta(actual);
            await r.fs.crearDir(r.parts);
          } else if (st.type !== 'dir') throw new FsError('ENOTDIR');
        }
        return;
      }
      const r = this._ruta(p);
      if (r.montaje && !r.parts.length) throw new FsError('EEXIST');
      return r.fs.crearDir(r.parts);
    }

    async borrar(p, recursivo) {
      const r = this._ruta(p);
      if (r.montaje && !r.parts.length) throw new FsError('EBUSY', 'Es un punto de montaje (usa umount)');
      if (!r.montaje && p === '/') throw new FsError('EBUSY');
      return r.fs.borrar(r.parts, recursivo);
    }

    async tocar(p) {
      const s = await this.stat(p);
      if (!s) return this.escribir(p, new Uint8Array(0));
      const r = this._ruta(p);
      return r.fs.tocar(r.parts);
    }

    async copiar(origen, destino) {
      if (destino === origen || destino.startsWith(origen + '/'))
        throw new FsError('EINVAL', 'No se puede copiar un directorio dentro de sí mismo');
      const s = await this.stat(origen);
      if (!s) throw new FsError('ENOENT');
      if (s.type === 'file') return this.escribir(destino, await this.leer(origen));
      const sd = await this.stat(destino);
      if (!sd) await this.crearDir(destino);
      else if (sd.type !== 'dir') throw new FsError('ENOTDIR');
      for (const e of await this.listar(origen)) {
        await this.copiar(ruta.unir(origen, e.name), ruta.unir(destino, e.name));
      }
    }

    async mover(origen, destino) {
      if (origen === destino) return;
      if (destino.startsWith(origen + '/')) throw new FsError('EINVAL', 'No se puede mover un directorio dentro de sí mismo');
      const a = this._ruta(origen);
      const b = this._ruta(destino);
      if (a.fs === this.local && b.fs === this.local) {
        if (origen === '/mnt' || origen === '/') throw new FsError('EBUSY');
        const sd = await this.stat(destino);
        if (sd) await this.borrar(destino, true);
        return this.local.renombrar(a.parts, b.parts);
      }
      if (a.montaje && !a.parts.length) throw new FsError('EBUSY', 'Es un punto de montaje (usa umount)');
      await this.copiar(origen, destino);
      await this.borrar(origen, true);
    }

    async uso() {
      let cuota = null;
      try {
        if (navigator.storage && navigator.storage.estimate) cuota = await navigator.storage.estimate();
      } catch (e) {
        /* nada */
      }
      return { usado: this.local.usoBytes(), cuota };
    }
  }

  TC.FsError = FsError;
  TC.MENSAJES_FS = MENSAJES;
  TC.ruta = ruta;
  TC.VFS = VFS;
  TC.texto = { codificar: (s) => enc.encode(s), decodificar: (b) => dec.decode(b) };
})();
