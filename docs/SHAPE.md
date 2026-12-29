# Forme des gouttes — contrat de rendu

Version 2 (lot 6.4d.1, 25 décembre 2026 : goutte pendante et traîne au bord d'un surplomb). La référence exécutable est `dropShapePoint` / `dropShapeConsts` dans
`packages/three/src/dropShape.ts` (testée par `packages/three/test/shape.test.ts`). Le vertex shader TSL
(`dropMaterial.ts`) et le nœud Custom HLSL du plugin Unreal en sont des copies ligne à ligne : toute modification se
fait d'abord dans la référence, puis dans les deux shaders.

La forme ne dépend que des 4 attributs d'instance (PLAN §5.1), de l'angle de contact du matériau et de la gravité
courante. Ni le solveur ni le fichier `.dsweat` ne la connaissent : le rayon de contact `a` reste celui du solveur.

## Entrées

| Grandeur | Source |
|---|---|
| `a` | `iPosRadius.w × iMisc.x` (rayon de contact × fondu), m |
| `N` | `normalize(iNormalStretch.xyz)` |
| `T` | `iDirPend.xyz` projeté dans le plan de `N`, normalisé ; à défaut `N × (0,1,0)` (ou `(1,0,0)` si `|N.y| ≥ 0,9`) |
| `B` | `N × T` |
| `stretch`, `pend`, `seed`, `asym`, chute | `iNormalStretch.w ≥ 1`, `iDirPend.w`, `iMisc.z`, `iMisc.w`, `iMisc.y > 0,5` |
| `θ` | `clamp(contactAngle × (1 + (seed − 0,5) × 0,25), 0,05, 3,0)` rad |
| `g` | gravité monde en unités de g (défaut `(0, −1, 0)` ; le live y ajoute l'inertie), ramenée dans le repère du champ par l'inverse de sa matrice monde : `g_L = normalize(M⁻¹·(g, 0)) × |g|` ; puis `gT = g_L·T`, `gB = g_L·B`, `gN = g_L·N` |
| `ℓc` | longueur capillaire, 2,7 mm pour l'eau (paramètre de matériau) |
| `sag` | force de l'affaissement, 1 (paramètre de matériau) |

## Constantes par goutte

```text
R = a / sin θ            h0 = R (1 − cos θ)
hp = 2 ℓc sin(θ/2)       c = max(0, −gN) / hp
F(z) = (1 + (z c)⁴)^(−1/4)
h1 = h0 F(h0)            loss = 1 − F(h0)
rhoMax = θ ≤ π/2 ? a : R
st = √(gT² + gB²)        Bo = (a / ℓc)²
gl = max(√(st² + gN²), 1e−9)
eN = 1,2 pend max(0, gN) / gl          eT = 1,2 pend st / gl
k = min(0,5 · sag · Bo · st, 0,35 a / max(h1 (1 + eN), 1e−9))
(dx, dy) = (gT, gB) / st, ou (0, 0) si st ≤ 1e−9
glisse = 1 − sat(2 gN / gl) · sat(3 st / gl) · (1 − sat(1,5 dx))
stretch' = 1 + (stretch − 1) glisse     asym' = asym · glisse
ey = 1 + (seed − 0,5) × 0,12
```

## Sommet du dôme `(ca, sa, s)`

Goutte en vol : `φ = s π/2`, position `(a sin φ ca, a sin φ sa ey, a cos φ stretch)`, normale
`(sin φ ca, sin φ sa / ey, cos φ / stretch)`.

Goutte posée :

1. Profil. Si `s ≤ 1` : `φ = s θ`, `rho0 = R sin φ`, `z0 = R (cos φ − cos θ)`, dérivées `rho0' = R θ cos φ`,
   `z0' = −R θ sin φ` ; `m = sin(π s)`, `m' = π cos(π s)` ;
   `rho = rho0 + (rhoMax − rho0) loss m`, `z = z0 F(z0)` ;
   `rho' = rho0' (1 − loss m) + (rhoMax − rho0) loss m'`, `z' = F(z0)⁵ z0'` ;
   normale du profil `(nr, nz) = (−z', rho') / |(rho', z')|`.
   Sinon (disque de base) : `rho = a (2 − s)`, `z = 0`, `(nr, nz) = (0, −1)`.
2. `x = rho ca`, `y = rho sa ey` ; normale `(nr ca, nr sa / ey, nz)`.
3. Glisse : si `x < 0`, `sx = stretch'` et `corner = clamp((stretch' − 1,3)/0,9, 0, 0,7) · clamp(−x/a, 0, 1)^1,5`,
   sinon `sx = 1`, `corner = 0`. `x ← x sx`, `y ← y (1 − corner)` ; normale `nx /= sx`,
   `ny /= max(1 − corner, 0,05)`.
4. Bascule et pendante : `tilt = max(0,2, 1 + asym' · x_avant / a)` (x d'avant l'étirement),
   `sz = (1 + eN) tilt`, `neck = 1 − 0,25 pend z / max(h1, 1e−9)` ;
   `x ← x neck`, `y ← y neck`, `Z = z sz` ; normale `nx /= neck`, `ny /= neck`, `nz /= sz`.
5. Affaissement et retombée : `q = eT z / max(h1, 1e−9)`, `d = k Z + q z` ; `x ← x + dx d`, `y ← y + dy d` ; normale
   `nz ← nz − (k + 2 q / sz) (dx nx + dy ny)`.
6. Normale normalisée. Position monde-local : `p + T x + B y + N Z`.

Bord (assombrissement, caustique) : `rim = clamp(1 − (nz − cos θ)/(1 − cos θ), 0, 1)` avec la normale du profil
de l'étape 1 (1 sur le disque de base, 0,5 en vol). Épaisseur pour la transmission : `h1` (posée), `2a` (en vol).

## Col d'une goutte qui se détache (lot 6.4d.3)

`pinchTime` (Three.js) ou `PinchTime` (Unreal) : 0,04 s par défaut, 0 pour aucun col. C'est une exagération
artistique : à la vraie vitesse, un col se rompt en une image. Aucun shader ne change. Une passe reprend les instances déjà
évaluées (référence `packages/three/src/pinch.ts`, port `DropSweatPinch.cpp`).

Le lien entre un arc et sa goutte se calcule une fois par fichier : même tick, même point d'appui. Durées en multiples de
`P = pinchTime`, instant 0 au départ de l'arc :

| Phase | Instant | Dessin |
|---|---|---|
| étirement | de −2,25 P (−1 P au moins, selon l'attente de la goutte) à 0 | une boule naît dans la pointe et grossit de 0,25 r à r ; la goutte s'allonge jusqu'à ce que la boule tienne sous le support ; la base passe du rayon entier à celui du reliquat |
| col | 0 à P | la boule part, retenue ; la `pend` du reliquat dépasse 1 (3,6 au plus) et sa pointe la suit, au contact à P |
| rupture | après P | la boule reprend sa trajectoire à 3 P et sa forme de vol à 2,5 P ; la pointe se rétracte jusqu'à 3 P |

Sans col : une goutte qui arrive en courant et tombe aussitôt, une chute plus courte que 3 P, un reliquat qui disparaît avant
3 P, deux chutes trop proches de la même goutte. L'effet s'arrête tant que du givre tient des gouttes. Le mode live ne
l'a pas : il ne connaît pas la chute à l'avance.

## Loupe et lentille (lot 6.4d.4)

La goutte lit l'image du fond, déjà rendue, à l'UV d'écran `uv − n.xy P a / profondeur · 0,5 · refract · k`, avec `n` la normale
en vue et `P` les deux échelles de la projection. À `k = 1`, une sphère lit partout son propre centre : couleur presque unie.
Au-delà, elle lit de l'autre côté du centre : le fond s'inverse, réduit `k − 1` fois.

`k = 1 + (lens − 1) · w`, `lens = 5` par défaut (`DropSweat_Lens` dans Unreal). `w = 1` en vol, `smoothstep(0,2, 0,8, pend)` pour une
goutte posée, 0 sur le disque de base. Une goutte posée sur un support ne change donc pas : le support est trop près
pour s'inverser. Une UV hors de l'écran est repliée en miroir : `1 − |1 − |uv||`.

Limites : `lens` est un choix d'image, pas un calcul d'optique. La goutte ne voit que ce que l'écran montre, objets proches de la
caméra compris.

## Propriétés vérifiées par les tests

- `a = 0,2 mm` : calotte sphérique exacte (position à 1e−7 m, normale de sphère).
- Au sol, la hauteur reste sous `hp`, le rapport `h1/h0` décroît avec la taille, le bord reste au rayon `a` avec
  l'angle de contact `θ` ; à 8 mm, `h1 > 0,75 hp` (sommet de flaque).
- Paroi et plafond : pas d'aplatissement.
- Pendante : sous un plafond, allongée le long de la normale (× 2,2 au plus) ; sur une tranche verticale, pas plus loin
  du support mais plus basse de `1,2 h1`.
- Traîne : effacée quand la goutte bouge en travers d'un surplomb en pente (elle oscille au bord sans avancer), entière au
  sol, sur une paroi, sous un plafond, et en descente.
- Paroi : l'apex descend avec la taille (< 3 % de `a` à 0,3 mm, > 25 % à 4 mm), jamais au-delà de `0,36 a`.
- Normales à moins de 14° de la normale géométrique (différences finies), pour 60° et 120°, posées, en pente, en glisse
  modérée et en vol ; à moins de 22° pour une goutte pendante (le resserrement du col n'y est pas compté).
