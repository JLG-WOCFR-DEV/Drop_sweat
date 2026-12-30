import { BufferAttribute, BufferGeometry, MeshPhysicalNodeMaterial, SkinnedMesh, Mesh, type Texture } from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { applyMud } from './mud.ts';
import { mix32, unit } from './mudHash.ts';
import { CRUST_FULL, makeMudCrust, type MudCrustOptions } from './mudCrustGeometry.ts';
// typages TSL désactivés comme dans mud.ts
const TSL: any = TSLTyped;
const { Fn, uniform, float, vec2, vec3, vec4, ivec3, uint, uvec3, floor, dot, smoothstep, normalGeometry, positionViewDirection, attribute, varying, saturate, select, mix, max, normalView, normalLocal, positionLocal, positionGeometry, tangentView, bitangentView } = TSL;

export interface MudCrustSetup extends MudCrustOptions {
  /** épaisseur de la croûte, en mètres */
  thickness?: number;
  /** géométrie déjà faite par `mudCrustGeometry`, à garder d'un maillage à l'autre */
  geometry?: BufferGeometry;
}

/** Croûte du bas d'une chaussure, en géométrie Three.js : une seule fois par modèle, quelques dixièmes de seconde. */
export function mudCrustGeometry(source: BufferGeometry, opts: MudCrustOptions = {}): BufferGeometry {
  const read = (name: string) => {
    const a = source.getAttribute(name);
    if (!a) return null;
    const out = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) for (let c = 0; c < a.itemSize; c++) out[i * a.itemSize + c] = a.getComponent(i, c);
    return out;
  };
  const c = makeMudCrust({ positions: read('position')!, indices: source.index?.array, joints: read('skinIndex'), weights: read('skinWeight') }, opts);
  const g = new BufferGeometry();
  g.setIndex(new BufferAttribute(c.indices, 1));
  g.setAttribute('position', new BufferAttribute(c.positions, 3));
  g.setAttribute('normal', new BufferAttribute(c.normals, 3));
  g.setAttribute('tangent', new BufferAttribute(c.tangents, 4));
  g.setAttribute('uv', new BufferAttribute(c.slopes, 2));
  g.setAttribute('uv1', new BufferAttribute(c.levels, 2));
  if (c.joints && c.weights) {
    g.setAttribute('skinIndex', new BufferAttribute(c.joints, 4));
    g.setAttribute('skinWeight', new BufferAttribute(c.weights, 4));
  }
  return g;
}

/** Bruit de valeur et sa pente exacte : (pente xyz, valeur 0..1). `Grain` du HLSL. */
const grain = Fn(([p]: [any]) => {
  const i = floor(p).toVar(), f = p.sub(i).toVar(), s = f.mul(f).mul(vec3(3).sub(f.mul(2))).toVar(), d = f.mul(float(1).sub(f)).mul(6).toVar();
  const id = uvec3(ivec3(i)).toVar();
  const at = (x: number, y: number, z: number) => unit(mix32(id.x.add(uint(x)).mul(uint(0x9e3779b1)).add(id.y.add(uint(y)).mul(uint(0x5f356495))).add(id.z.add(uint(z)).mul(uint(0x1b873593))))).toVar();
  const a = at(0, 0, 0), b = at(1, 0, 0), c = at(0, 1, 0), e = at(1, 1, 0), g = at(0, 0, 1), h = at(1, 0, 1), k = at(0, 1, 1), l = at(1, 1, 1);
  const k1 = b.sub(a), k2 = c.sub(a), k3 = g.sub(a), k4 = a.sub(b).sub(c).add(e), k5 = a.sub(c).sub(g).add(k), k6 = a.sub(b).sub(g).add(h);
  const k7 = b.sub(a).add(c).sub(e).add(g).sub(h).sub(k).add(l);
  const slope = d.mul(vec3(
    k1.add(k4.mul(s.y)).add(k6.mul(s.z)).add(k7.mul(s.y).mul(s.z)), k2.add(k5.mul(s.z)).add(k4.mul(s.x)).add(k7.mul(s.z).mul(s.x)), k3.add(k6.mul(s.x)).add(k5.mul(s.y)).add(k7.mul(s.x).mul(s.y))));
  return vec4(slope, a.add(k1.mul(s.x)).add(k2.mul(s.y)).add(k3.mul(s.z)).add(k4.mul(s.x).mul(s.y)).add(k5.mul(s.y).mul(s.z)).add(k6.mul(s.z).mul(s.x)).add(k7.mul(s.x).mul(s.y).mul(s.z)));
}).setLayout({ name: 'dsCrustGrain', type: 'vec4', inputs: [{ name: 'p', type: 'vec3' }] });

/**
 * Ajoute à un maillage sali par `applyMud` une croûte de terre autour de la semelle : elle dépasse du contour, s'épaissit quand
 * la boue augmente, sèche avec elle. `mud` est le retour de `applyMud` : les deux partagent leurs uniformes.
 * Renvoie le maillage ajouté, son épaisseur et `restore()`.
 */
export function addMudCrust(host: Mesh, map: Texture, mud: Pick<ReturnType<typeof applyMud>, 'uniforms'>, opts: MudCrustSetup = {}) {
  const u = mud.uniforms;
  const geometry = opts.geometry ?? mudCrustGeometry(host.geometry, opts);
  const mat = new MeshPhysicalNodeMaterial();
  const skinned = (host as SkinnedMesh).isSkinnedMesh && geometry.hasAttribute('skinIndex');
  let crust = new Mesh(geometry, mat);
  if (skinned) {
    const s = new SkinnedMesh(geometry, mat);
    s.bind((host as SkinnedMesh).skeleton, (host as SkinnedMesh).bindMatrix);
    crust = s;
  }
  const thickness = uniform(opts.thickness ?? 0.005);

  // écart entre le niveau du sommet et le seuil : la croûte part des creux du bas, monte et s'épaissit avec la boue
  const over = Fn(() => {
    const f = saturate(float(1).sub(positionGeometry.y.sub(u.ground).div(max(u.reach, 1e-6))));
    const m = u.mud.mul(select(u.reach.greaterThan(0), f.mul(f), float(1)));
    return attribute('uv1', 'vec2').x.sub(mix(float(1.5), float(CRUST_FULL), saturate(m.sub(0.25).div(0.75))));
  })();
  const restP = varying(positionGeometry, 'dsCrustP'), restN = varying(normalGeometry, 'dsCrustN'), axis = varying(attribute('uv1', 'vec2').y, 'dsCrustA');
  const x = varying(over, 'dsCrustX'), slope = varying(attribute('uv', 'vec2'), 'dsCrustS');
  // bord raide puis plateau bosselé ; sous le seuil, le sommet s'enfonce d'un millimètre au plus dans le support
  const push = select(over.greaterThan(0), over.div(over.add(0.45)).add(over.mul(0.35)), max(over.mul(2.5), -0.2));
  mat.positionNode = positionLocal.add(normalLocal.mul(push.mul(thickness)));

  const dry = saturate(u.dryness.mul(1.6).sub(0.6));
  // grains de terre de 1,8 et 0,7 mm, plus marqués à sec, éteints quand ils passent sous le pixel : (pente en m/m, valeur centrée)
  const soil = Fn(() => {
    const pixel = max(dot(restP.dFdx(), restP.dFdx()), dot(restP.dFdy(), restP.dFdy())).sqrt().toVar();
    const one = (size: number, height: number) => grain(restP.div(size)).sub(vec4(0, 0, 0, 0.5)).mul(vec4(vec3(height / size), 1)).mul(float(1).sub(smoothstep(0.25, 0.7, pixel.div(size))));
    return one(1.8e-3, 6e-4).add(one(7e-4, 2e-4).mul(vec4(1, 1, 1, 0.6))).mul(mix(float(0.35), float(1), dry));
  })().toVar('dsCrustSoil');
  // teinte de la boue épaisse de mud.ts, plus sombre au bord, où la croûte rejoint le support
  mat.colorNode = u.color.mul(mix(u.color.mul(0.35).add(0.24), vec3(1), dry)).mul(mix(float(0.7), float(1), saturate(x.mul(4)))).mul(soil.w.mul(0.4).add(1));
  mat.roughnessNode = mix(float(0.28), float(0.95), dry);
  const own = applyMud(crust, map, { uniforms: u });
  // relief de la croûte ajouté à celui des taches
  const stain = mat.normalNode as any;
  mat.normalNode = Fn(() => {
    const y = max(x, 0), k = float(0.45).div(y.add(0.45).mul(y.add(0.45))).add(0.35).mul(thickness);
    const n = restN.normalize().toVar(), t = select(axis.greaterThan(0.5), n.cross(vec3(0, 0, 1)), vec3(n.z, 0, n.x.negate())).normalize().toVar();
    const s = slope.mul(k).add(vec2(dot(soil.xyz, t), dot(soil.xyz, n.cross(t)))).toVar();
    const bent = normalView.sub(tangentView.mul(s.x)).sub(bitangentView.mul(s.y)).normalize();
    return stain.add(bent).sub(normalView).normalize();
  })();
  // la terre est rugueuse : ses grains cachent le reflet rasant, sinon chaque paquet frais a un liseré de ciel
  mat.specularIntensityNode = saturate(normalView.dot(positionViewDirection).mul(2.5));
  // arête plus fine qu'un pixel : plus rugueuse, sinon elle devient un filet clair (même formule que NormalCurvatureToRoughness d'Unreal)
  const nx = normalView.dFdx(), ny = normalView.dFdy();
  mat.roughnessNode = max(mat.roughnessNode as any, saturate(max(dot(nx, nx), dot(ny, ny)).pow(1 / 3)));
  mat.needsUpdate = true;
  crust.castShadow = host.castShadow;
  crust.receiveShadow = host.receiveShadow;
  host.add(crust);
  return {
    mesh: crust,
    thickness,
    restore() {
      own.restore();
      host.remove(crust);
      mat.dispose();
      if (!opts.geometry) geometry.dispose();
    },
  };
}
