// Messages du Studio : un seul à la fois, en bas au centre. Une erreur reste jusqu'au clic ou au message suivant, une
// information s'efface seule, une demande (`ask`) reste comme une erreur. `aria-live` : lu par un lecteur d'écran sans prendre le focus.
export type NoticeKind = 'info' | 'ask' | 'busy' | 'error';

let box: HTMLElement | null = null;
let timer = 0;

export function notify(text: string, kind: NoticeKind = 'info'): void {
  if (!box) {
    box = document.createElement('div');
    box.id = 'notice';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    box.addEventListener('click', () => { if (box!.dataset.kind !== 'busy') clearNotice(); });
    document.body.append(box);
  }
  clearTimeout(timer);
  box.textContent = text;
  box.dataset.kind = kind;
  box.hidden = false;
  if (kind === 'info') timer = window.setTimeout(clearNotice, 6000);
}

export function clearNotice(): void {
  clearTimeout(timer);
  if (box) box.hidden = true;
}

/** message d'une exception, sans le détail technique d'un JSON ou d'un binaire illisible */
export function reasonOf(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  // GLTFLoader sur une page HTML (fichier absent renvoyé en page d'accueil) ou sur un fichier quelconque
  if (/is not valid JSON|Unexpected token|JSON\.parse/i.test(m)) return 'fichier absent ou qui n\'est pas un glTF';
  if (/responded with 404|→ 404/.test(m)) return 'fichier introuvable';
  return m;
}
