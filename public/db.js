(function (global) {
  'use strict';

  const DB_NAME = 'TaskFlowDB';
  const DB_VERSION = 1;
  const TASK_STORE = 'tasks';
  const META_STORE = 'meta';
  const MIRROR_TASKS_KEY = 'taskflow_tasks_mirror_v1';
  const MIRROR_META_KEY = 'taskflow_meta_mirror_v1';

  let dbInstance = null;

  function safeLocalGet(key, fallback) {
    try {
      const raw = global.localStorage ? global.localStorage.getItem(key) : null;
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function safeLocalSet(key, value) {
    try {
      if (global.localStorage) {
        global.localStorage.setItem(key, JSON.stringify(value));
      }
    } catch (e) {
      // Ignore storage quota or restricted localStorage errors
    }
  }

  function openDatabase() {
    if (dbInstance) {
      return Promise.resolve(dbInstance);
    }
    if (!('indexedDB' in global)) {
      return Promise.resolve(null);
    }

    return new Promise((resolve) => {
      try {
        const req = global.indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = function (event) {
          const db = event.target.result;
          if (!db.objectStoreNames.contains(TASK_STORE)) {
            const store = db.createObjectStore(TASK_STORE, { keyPath: 'id' });
            store.createIndex('date', 'date', { unique: false });
            store.createIndex('status', 'status', { unique: false });
            store.createIndex('date_status', ['date', 'status'], { unique: false });
          }
          if (!db.objectStoreNames.contains(META_STORE)) {
            db.createObjectStore(META_STORE, { keyPath: 'key' });
          }
        };
        req.onsuccess = function (event) {
          dbInstance = event.target.result;
          dbInstance.onversionchange = function () {
            if (dbInstance) {
              dbInstance.close();
              dbInstance = null;
            }
          };
          resolve(dbInstance);
        };
        req.onerror = function () {
          resolve(null);
        };
      } catch (err) {
        resolve(null);
      }
    });
  }

  async function init() {
    const db = await openDatabase();
    if (!db) return false;
    // Recover from localStorage mirror only if IndexedDB tasks store is completely empty
    const current = await getAllTasks();
    if (current.length === 0) {
      const mirrored = safeLocalGet(MIRROR_TASKS_KEY, []);
      if (Array.isArray(mirrored) && mirrored.length > 0) {
        await bulkSaveTasks(mirrored);
      }
    }
    return true;
  }

  async function getAllTasks() {
    const db = await openDatabase();
    if (!db) {
      return safeLocalGet(MIRROR_TASKS_KEY, []);
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(TASK_STORE, 'readonly');
        const req = tx.objectStore(TASK_STORE).getAll();
        req.onsuccess = function () {
          const rows = Array.isArray(req.result) ? req.result : [];
          resolve(rows);
        };
        req.onerror = function () {
          resolve(safeLocalGet(MIRROR_TASKS_KEY, []));
        };
      } catch (err) {
        resolve(safeLocalGet(MIRROR_TASKS_KEY, []));
      }
    });
  }

  async function syncMirror() {
    const all = await getAllTasks();
    safeLocalSet(MIRROR_TASKS_KEY, all);
    return all;
  }

  async function saveTask(task) {
    const db = await openDatabase();
    if (!db) {
      const tasks = safeLocalGet(MIRROR_TASKS_KEY, []);
      const idx = tasks.findIndex((t) => t.id === task.id);
      if (idx >= 0) tasks[idx] = task;
      else tasks.push(task);
      safeLocalSet(MIRROR_TASKS_KEY, tasks);
      return task;
    }

    await new Promise((resolve, reject) => {
      const tx = db.transaction(TASK_STORE, 'readwrite');
      tx.objectStore(TASK_STORE).put(task);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    await syncMirror();
    return task;
  }

  async function deleteTask(id) {
    const db = await openDatabase();
    if (!db) {
      const tasks = safeLocalGet(MIRROR_TASKS_KEY, []).filter((t) => t.id !== id);
      safeLocalSet(MIRROR_TASKS_KEY, tasks);
      return;
    }

    await new Promise((resolve, reject) => {
      const tx = db.transaction(TASK_STORE, 'readwrite');
      tx.objectStore(TASK_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    await syncMirror();
  }

  async function bulkSaveTasks(tasks) {
    if (!Array.isArray(tasks) || tasks.length === 0) return;
    const db = await openDatabase();
    if (!db) {
      const existing = safeLocalGet(MIRROR_TASKS_KEY, []);
      const map = new Map(existing.map((t) => [t.id, t]));
      for (const task of tasks) {
        if (task && task.id) map.set(task.id, task);
      }
      safeLocalSet(MIRROR_TASKS_KEY, Array.from(map.values()));
      return;
    }

    await new Promise((resolve, reject) => {
      const tx = db.transaction(TASK_STORE, 'readwrite');
      const store = tx.objectStore(TASK_STORE);
      for (const task of tasks) {
        if (task && task.id) {
          store.put(task);
        }
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    await syncMirror();
  }

  async function replaceAllTasks(tasks) {
    const safeList = Array.isArray(tasks) ? tasks.filter((t) => t && t.id) : [];
    const db = await openDatabase();
    if (!db) {
      safeLocalSet(MIRROR_TASKS_KEY, safeList);
      return;
    }

    await new Promise((resolve, reject) => {
      const tx = db.transaction(TASK_STORE, 'readwrite');
      const store = tx.objectStore(TASK_STORE);
      store.clear();
      for (const task of safeList) {
        store.put(task);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    safeLocalSet(MIRROR_TASKS_KEY, safeList);
  }

  async function getMeta(key, defaultValue = null) {
    const db = await openDatabase();
    if (!db) {
      const meta = safeLocalGet(MIRROR_META_KEY, {});
      return Object.prototype.hasOwnProperty.call(meta, key) ? meta[key] : defaultValue;
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(META_STORE, 'readonly');
        const req = tx.objectStore(META_STORE).get(key);
        req.onsuccess = function () {
          if (req.result && Object.prototype.hasOwnProperty.call(req.result, 'value')) {
            resolve(req.result.value);
          } else {
            const meta = safeLocalGet(MIRROR_META_KEY, {});
            resolve(Object.prototype.hasOwnProperty.call(meta, key) ? meta[key] : defaultValue);
          }
        };
        req.onerror = function () {
          const meta = safeLocalGet(MIRROR_META_KEY, {});
          resolve(Object.prototype.hasOwnProperty.call(meta, key) ? meta[key] : defaultValue);
        };
      } catch (err) {
        resolve(defaultValue);
      }
    });
  }

  async function setMeta(key, value) {
    const meta = safeLocalGet(MIRROR_META_KEY, {});
    meta[key] = value;
    safeLocalSet(MIRROR_META_KEY, meta);

    const db = await openDatabase();
    if (!db) return value;

    await new Promise((resolve, reject) => {
      const tx = db.transaction(META_STORE, 'readwrite');
      tx.objectStore(META_STORE).put({ key, value });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return value;
  }

  async function saveRuntimeBundle(bundle) {
    try {
      if (global.localStorage) {
        global.localStorage.setItem('taskflow_runtime_bundle', JSON.stringify(bundle));
      }
    } catch (e) {
      // Ignore quota errors for large bundle in localStorage; IndexedDB holds it cleanly
    }
    return setMeta('runtime_bundle', bundle);
  }

  async function getRuntimeBundle() {
    return getMeta('runtime_bundle', null);
  }

  global.TaskFlowDB = {
    init,
    getAllTasks,
    saveTask,
    deleteTask,
    bulkSaveTasks,
    replaceAllTasks,
    getMeta,
    setMeta,
    saveRuntimeBundle,
    getRuntimeBundle
  };
})(window);
