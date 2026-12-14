const prefix = 'commonroom-draft:';

// A new page owns a distinct namespace, even when the browser duplicates a tab.
export function draftStore(storage, owner, onFailure) {
  const own = prefix + owner + ':';
  const key = (project, path) => own + JSON.stringify([project, path]);
  function attempt(fn, fallback) {
    try { return fn(storage()); }
    catch { onFailure(); return fallback; }
  }
  return {
    capture(project, tab) {
      const content = tab.model.getValue();
      if (content === tab.savedContent && !tab.writing) return this.clear(project, tab.path);
      return this.save({ project, path: tab.path, base: tab.savedContent, hash: tab.hash, content, pendingSave: !!tab.writing });
    },
    save(draft) {
      return attempt(store => {
        store.setItem(key(draft.project, draft.path), JSON.stringify({ ...draft, time: Date.now() }));
        return true;
      }, false);
    },
    clear(project, path) {
      return attempt(store => { store.removeItem(key(project, path)); return true; }, false);
    },
    list(project) {
      return attempt(store => {
        const items = [];
        for (let i = 0; i < store.length; i++) {
          const id = store.key(i);
          if (!id?.startsWith(prefix) || id.startsWith(own)) continue;
          const raw = store.getItem(id);
          if (!raw) continue;
          let draft;
          try { draft = JSON.parse(raw); } catch { onFailure(); continue; }
          if (draft?.project === project && [draft.path, draft.base, draft.content].every(value => typeof value === 'string')) items.push({ ...draft, id, raw });
        }
        return items.sort((a, b) => b.time - a.time);
      }, []);
    },
    discard(item) {
      return attempt(store => {
        if (store.getItem(item.id) !== item.raw) return false;
        store.removeItem(item.id);
        return true;
      }, false);
    },
  };
}
