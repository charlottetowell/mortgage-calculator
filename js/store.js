/*
 * Browser-only persistence: named models in localStorage, the working draft,
 * share links (state in the URL hash) and JSON import/export.
 */
(function () {
  'use strict';

  const MODELS_KEY = 'mortgage-planner:models:v1';
  const DRAFT_KEY = 'mortgage-planner:draft:v1';

  function read(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }
  function write(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      return false;
    }
  }

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  function listModels() {
    const all = read(MODELS_KEY, {});
    return Object.values(all).sort((a, b) => b.updatedAt - a.updatedAt);
  }
  function getModel(id) {
    return read(MODELS_KEY, {})[id] || null;
  }
  function saveModel({ id, name, state }) {
    const all = read(MODELS_KEY, {});
    const now = Date.now();
    const modelId = id && all[id] ? id : uid();
    all[modelId] = {
      id: modelId,
      name: (name || 'Untitled model').trim() || 'Untitled model',
      createdAt: all[modelId] ? all[modelId].createdAt : now,
      updatedAt: now,
      state: JSON.parse(JSON.stringify(state)),
    };
    if (!write(MODELS_KEY, all)) throw new Error('Could not save: browser storage is full or blocked.');
    return all[modelId];
  }
  function renameModel(id, name) {
    const all = read(MODELS_KEY, {});
    if (!all[id]) return;
    all[id].name = name;
    all[id].updatedAt = Date.now();
    write(MODELS_KEY, all);
  }
  function deleteModel(id) {
    const all = read(MODELS_KEY, {});
    delete all[id];
    write(MODELS_KEY, all);
  }
  function importModels(list) {
    const all = read(MODELS_KEY, {});
    let n = 0;
    for (const m of list) {
      if (!m || typeof m !== 'object' || !m.state) continue;
      const id = uid();
      all[id] = {
        id,
        name: String(m.name || 'Imported model').slice(0, 60),
        createdAt: Date.now(),
        updatedAt: Date.now() + n,
        state: m.state,
      };
      n++;
    }
    write(MODELS_KEY, all);
    return n;
  }

  function loadDraft() { return read(DRAFT_KEY, null); }
  function saveDraft(draft) { write(DRAFT_KEY, draft); }

  // URL-safe base64 of UTF-8 JSON
  function encode(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let bin = '';
    bytes.forEach(b => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function decode(str) {
    const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '==='.slice((b64.length + 3) % 4));
    const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  window.Store = {
    listModels, getModel, saveModel, renameModel, deleteModel, importModels,
    loadDraft, saveDraft, encode, decode,
  };
})();
