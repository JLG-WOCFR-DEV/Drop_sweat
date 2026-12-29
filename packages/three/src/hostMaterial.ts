/** propriétés d'identité, jamais recopiées ; `reflectivity` : sens différent selon le matériau source (indice optique ici) */
const NOT_COPIED = new Set(['uuid', 'name', 'type', 'version', 'userData', 'defines', 'reflectivity']);

/**
 * Recopie dans un matériau à nœuds tout ce que les deux matériaux ont en commun (transparence, découpe, relief, vernis,
 * nœuds…) : l'humidité ne doit rien changer d'autre à l'aspect de l'hôte. Les textures restent partagées.
 */
export function copyMaterial(from: any, to: any): void {
  for (const own of Object.keys(from)) {
    // champs privés à accesseur public (`_alphaTest`, `_transmission`…) : passer par l'accesseur
    const k = own.startsWith('_') ? own.slice(1) : own;
    if (NOT_COPIED.has(k) || /^is[A-Z]/.test(k) || !(k in to)) continue;
    const v = from[k];
    if (v === undefined || typeof v === 'function') continue;
    to[k] = Array.isArray(v) ? v.slice() : v && typeof v.clone === 'function' && !v.isTexture && !v.isNode ? v.clone() : v;
  }
}
