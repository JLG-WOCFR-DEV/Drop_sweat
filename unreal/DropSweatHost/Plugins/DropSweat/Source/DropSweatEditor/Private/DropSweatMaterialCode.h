// Corps HLSL des nœuds Custom générés par -run=DropSweatBuild. Portage de packages/three/src/wetness.ts et
// dropMaterial.ts : mêmes formules, mêmes constantes ; les écarts sont notés au cas par cas.
#pragma once

namespace DropSweatMaterialCode
{
	/**
	 * Humidité (PLAN §5.3, §5.4) : 4 lectures `Load` et interpolation bilinéaire faite à la main sur l'humidité
	 * évaluée (jamais sur les instants), micro-condensation, normale perturbée (méthode de wetness.ts : gradient
	 * d'écran de la hauteur, repère normalisé). Entrées : UV, WetMap (texture), NormalWS, paramètres.
	 * Sortie : (humidité, couverture micro, hauteur du film, ancienneté) ; sortie additionnelle WetNormal (monde).
	 */
	inline const TCHAR* Wetness = TEXT(R"HLSL(
struct FDropSweatHash
{
	// hash de three/tsl (pcg, shadertoy XlGcRh) : graine convertie en entier non signé
	float H(float Seed)
	{
		uint S = uint(Seed) * 747796405u + 2891336453u;
		uint W = ((S >> ((S >> 28u) + 4u)) ^ S) * 277803737u;
		return float((W >> 22u) ^ W) * (1.0 / 4294967296.0);
	}
};
FDropSweatHash Hs;

float2 Size;
WetMap.GetDimensions(Size.x, Size.y);
float K = Intensity * (1.0 - Dryness);
float2 P = UV * Size - 0.5;
float2 I0 = floor(P);
float2 F = P - I0;
int2 Hi = int2(Size) - 1;
int2 C0 = clamp(int2(I0), int2(0, 0), Hi);
int2 C1 = clamp(int2(I0) + 1, int2(0, 0), Hi);
float W[4];
float Since = 1e6;
[unroll] for (int S = 0; S < 4; ++S)
{
	int2 C = int2((S & 1) ? C1.x : C0.x, (S & 2) ? C1.y : C0.y);
	float4 T = WetMap.Load(int3(C, 0));
	// RGBA8 : R, G = instants / durée de boucle ; B, A = forces. Âge pris modulo la boucle (toujours >= 0).
	float2 Age = Time - T.rg * Loop;
	if (Loop > 0) Age -= Loop * floor(Age / Loop);
	float W1 = T.b * saturate(1.0 - Age.x / DryTime);
	float W2 = T.a * saturate(1.0 - Age.y / DryTime);
	W[S] = max(W1, W2);
	Since = min(Since, min(T.b > 0 ? Age.x : 1e6, T.a > 0 ? Age.y : 1e6));
}
float Wl = lerp(lerp(W[0], W[1], F.x), lerp(W[2], W[3], F.x), F.y);
// relief : poids quintiques (dérivée continue d'un texel à l'autre)
float2 G = F * F * F * (F * (F * 6.0 - 15.0) + 10.0);
float Wh = lerp(lerp(W[0], W[1], G.x), lerp(W[2], W[3], G.x), G.y);
if (WetOverride >= 0) { Wl = WetOverride; Wh = 0; }
float Wet = Wl * K;
float WetH = Wh * K;

// micro-condensation : une goutte au plus par cellule de 1 mm, cellules hachées en espace UV
float2 Q = UV * (MetersPerUV / 1e-3);
float2 Cell = floor(Q);
float H0 = Hs.H(Cell.x * 157.1 + Cell.y * 311.7);
float H1 = Hs.H(Cell.x * 91.3 + Cell.y * 47.9 + 7.0);
float H2 = Hs.H(Cell.x * 13.7 + Cell.y * 171.3 + 3.3);
float H3 = Hs.H(Cell.x * 53.9 + Cell.y * 29.1 + 11.0);
float RM = lerp(MicroRMin, MicroRMax, H2 * H2);
float RC = RM / 1e-3;
float2 Center = float2(H0, H1) * (1.0 - RC * 2.0) + RC;
float D = length(frac(Q) - Center) / RC;
float Present = step(H3, MicroDensity) * saturate(Since / RegrowTime) * K * MicroMask;
float Dome = saturate(1.0 - D * D) * Present;
float MicroH = Dome * RM * 0.58;
float Coverage = smoothstep(0.0, 0.15, Dome);

// normale : gradient d'écran de la hauteur (m), repère d'écran normalisé, comme wetness.ts
float Height = WetH * FilmHeight * 0.002 + MicroH;
float2 DH = float2(ddx(Height), ddy(Height));
float3 Pos = Parameters.WorldPosition_CamRelative;
float3 SX = normalize(ddx(Pos));
float3 SY = normalize(ddy(Pos));
float3 N = normalize(NormalWS);
float3 R1 = cross(SY, N);
float3 R2 = cross(N, SX);
float Det = dot(SX, R1);
float3 Grad = sign(Det) * (DH.x * R1 + DH.y * R2);
WetNormal = normalize(abs(Det) * N - Grad);
return float4(Wet, Coverage, WetH, Since);
)HLSL");

	/** Application aux attributs : couleur (sortie principale), rugosité, vernis et sa rugosité (sorties additionnelles). */
	inline const TCHAR* WetApply = TEXT(R"HLSL(
float Wet = Sample.x;
OutRoughness = lerp(lerp(Roughness, WetRoughness, Wet), 0.03, Sample.y);
OutClearCoat = max(ClearCoat, Wet * 0.4);
OutClearCoatRoughness = lerp(ClearCoatRoughness, 0.05, Wet);
return BaseColor * lerp(1.0, Darken, Wet * Porosity);
)HLSL");

	/**
	 * Goutte : bord (0 à l'apex, 1 au contact ; UV.x = s du dôme généré, bord ≈ s²) et fausse caustique (croissant
	 * près du bord, du côté opposé à la projection de la lumière dans le plan du support). Axes d'instance en monde :
	 * AxisX = direction du mouvement T, AxisY = B, AxisZ = normale du support N. Sortie : (bord, caustique, 0, 0) ;
	 * sortie additionnelle SceneUV : UV de vue où lire le fond (nœud SceneColor), loupe de dropMaterial.ts.
	 * La réfraction d'Unreal (passe de distorsion) n'est pas utilisée : elle relit la couleur de scène après la
	 * translucidité, goutte comprise, et déplace hors de la silhouette l'éclairage de la goutte elle-même
	 * (DeferredShadingRenderer.cpp, r.Translucency.StandardSeparated à 0 par défaut).
	 */
	inline const TCHAR* DropShape = TEXT(R"HLSL(
float Rim = Falling > 0.5 ? 0.5 : saturate(UV.x * UV.x);
float3 N = normalize(AxisZ);
float3 T = normalize(AxisX);
float3 B = normalize(AxisY);
float Az = UV.y * 6.28318530718;
float3 Side = T * cos(Az) + B * sin(Az);
float3 L = normalize(LightDir);
float Ln = dot(L, N);
float3 Lt = L - N * Ln;
float LtLen = max(length(Lt), 1e-6);
float Away = saturate(-dot(Side, Lt) / LtLen);
float Caustic = Falling > 0.5 ? 0.0 : Away * Away * saturate(Ln) * smoothstep(0.02, 0.3, LtLen);
// loupe de dropMaterial.ts : fond lu en screenUV - (n.x P00, -n.y P11) × a / profondeur × 0,5 × Refract
// (repère vue d'Unreal : x à droite, y en haut, comme celui de Three.js ; UV de vue vers le bas dans les deux)
float A = length(AxisY); // rayon de contact (largeur de l'instance, à la variation de graine près)
float S = A / max(Depth, 1e-3) * 0.5 * Refract;
float3 NV = normalize(TransformWorldVectorToView(Parameters.WorldNormal));
float2 P = float2(ResolvedView.ViewToClip[0][0], ResolvedView.ViewToClip[1][1]);
SceneUV = GetViewportUV(Parameters) - float2(NV.x * P.x, -NV.y * P.y) * S;
return float4(Rim, Caustic * smoothstep(0.45, 0.9, Rim), 0, 0);
)HLSL");
}
