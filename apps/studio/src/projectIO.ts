// Fichiers du projet côté navigateur (lot 6.6a) : empreinte, enregistrement et ouverture par les fenêtres de Chrome.
// Un projet déjà enregistré est réécrit sur place : Chrome écrit à côté et ne remplace le fichier qu'une fois complet.
// Navigateur sans ces fenêtres : téléchargement et sélecteur de fichier ordinaires.
interface PickerWindow {
  showSaveFilePicker?: (o: object) => Promise<FileSystemFileHandle>;
  showOpenFilePicker?: (o: object) => Promise<FileSystemFileHandle[]>;
}
const w = window as unknown as PickerWindow;

export interface PickedFile { name: string; data: ArrayBuffer; handle: FileSystemFileHandle | null }

export async function sha256Hex(data: BufferSource): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** fenêtre fermée sans choix : null, toute autre erreur remonte */
const orNull = <T>(p: Promise<T>): Promise<T | null> => p.catch((e: unknown) => { if ((e as Error).name === 'AbortError') return null; throw e; });

export function downloadBlob(name: string, blob: Blob): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/**
 * Enregistre dans `handle`, ou dans le fichier choisi. `content` est appelé après la fenêtre, que Chrome n'ouvre que
 * juste après un geste. Renvoie null si l'utilisateur renonce.
 */
export async function saveText(name: string, handle: FileSystemFileHandle | null, content: () => Promise<string>): Promise<{ name: string; handle: FileSystemFileHandle | null } | null> {
  if (!w.showSaveFilePicker) {
    downloadBlob(name, new Blob([await content()], { type: 'application/json' }));
    return { name, handle: null };
  }
  const h = handle ?? await orNull(w.showSaveFilePicker({ suggestedName: name, types: [{ description: 'Projet du Studio', accept: { 'application/json': ['.json'] } }] }));
  if (!h) return null;
  const text = await content(), out = await h.createWritable();
  await out.write(text);
  await out.close();
  return { name: h.name, handle: h };
}

export async function pickFiles(): Promise<PickedFile[]> {
  if (w.showOpenFilePicker) {
    const handles = await orNull(w.showOpenFilePicker({ multiple: true })) ?? [];
    return Promise.all(handles.map(async (handle) => ({ name: handle.name, data: await (await handle.getFile()).arrayBuffer(), handle })));
  }
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  const files = await new Promise<File[]>((done) => {
    input.addEventListener('change', () => done([...(input.files ?? [])]));
    input.addEventListener('cancel', () => done([]));
    input.click();
  });
  return Promise.all(files.map(async (f) => ({ name: f.name, data: await f.arrayBuffer(), handle: null })));
}
