// Corps HLSL des nœuds Custom générés par -run=DropSweatBuild. Portage de packages/three/src/wetness.ts et
// dropMaterial.ts : mêmes formules, mêmes constantes ; les écarts sont notés au cas par cas.
#pragma once

namespace DropSweatMaterialCode
{
	/**
	 * Boue (lot 7.6b), portage de packages/three/src/mud.ts : mêmes formules, mêmes taches aux mêmes endroits. Carte
	 * T_DropSweat_Mud : R ordre du premier impact, G épaisseur, B distance à la fissure. Plusieurs lancers superposés (un par
	 * axe, deux décalages par zone) ; celui de poids w reçoit le réglage 1 − (1 − m)^w, donc leur réunion salit toujours m.
	 * Entrées : UV, MudMap, NormalTS, LocalPosM et LocalN (pose de repos), Mask et paramètres.
	 * Sortie : couleur de la boue ; sorties additionnelles OutRoughness (de la boue), OutNormal (tangente, mêlée au support), OutCover.
	 * Couleur et rugosité du support se mêlent hors de ce nœud : lues ici, elles compteraient dans la normale, et Unreal refuse
	 * alors un support dont la couleur dépend de PixelNormalWS (Fresnel). Mud 0 : couverture nulle, support rendu tel quel.
	 */
	inline const TCHAR* Mud = TEXT(R"HLSL(
struct FDropSweatMud
{
	// `dsMudMix` de mud.ts
	uint Mix(uint V)
	{
		V = (V ^ (V >> 16u)) * 0x85ebca6bu;
		V = (V ^ (V >> 13u)) * 0xc2b2ae35u;
		return V ^ (V >> 16u);
	}
	float Unit(uint H) { return float(H & 0xffffu) / 65536.0; }
	float At(uint2 Id, uint X, uint Y, uint Salt) { return Unit(Mix((Id.x + X) * 0x9e3779b1u + (Id.y + Y) * 0x5f356495u + Salt)); }
	// Out : (réglage − ordre, épaisseur en m, distance à la fissure, ordre de la tache) ; Far : 0 de près, 1 quand la carte est réduite
	void Plane(Texture2D Map, SamplerState Samp, uint I, float Weight, float Clean, float Thickness, float Far, float2 P, float2 GX, float2 GY, inout float4 Out)
	{
		float2 Q = P * 1.7, C = floor(Q), F = Q - C, S = F * F * (3.0 - 2.0 * F);
		uint2 Id = asuint(int2(C));
		// bruit de valeur : zones d'un demi-mètre environ, à l'échelle de la carte
		float K = lerp(lerp(At(Id, 0u, 0u, I + 1u), At(Id, 1u, 0u, I + 1u), S.x), lerp(At(Id, 0u, 1u, I + 1u), At(Id, 1u, 1u, I + 1u), S.x), S.y) * 8.0;
		float Zone = floor(K), Next = smoothstep(0.35, 0.65, K - Zone);
		for (uint J = 0u; J < 2u; ++J)
		{
			float E = Weight * (J ? Next : 1.0 - Next);
			[branch] if (E > 0.02)
			{
				uint H = Mix(uint(Zone) + J + 1u + I * 16u);
				float2 At2 = P + float2(Unit(H), Unit(H >> 16u));
				// première ligne de la carte en haut du panneau : V vers le bas
				float3 T = Map.SampleGrad(Samp, float2(At2.x, -At2.y), float2(GX.x, -GX.y), float2(GY.x, -GY.y)).rgb;
				// milieu de la case de 1/255 où l'ordre est rangé : sinon les premières taches sont à demi posées dès un réglage nul
				float Over = 1.0 - pow(Clean, E) - T.r - 0.5 / 255.0;
				float Thick = T.g * T.g * Thickness * max(saturate(Over * 255.0 + 0.5), Far);
				if (Thick > Out.y) { Out.y = Thick; Out.z = T.b; Out.w = T.r; }
				Out.x = max(Out.x, Over);
			}
		}
	}
} Md;

OutRoughness = 0.0;
OutNormal = NormalTS;
OutCover = 0.0;
[branch] if (Mud <= 0.0) return 0.0;

// repère du glTF (Y vers le haut), en mètres
float3 Rest = LocalPosM.xzy;
float3 P = (MudUV > 0.5 ? float3(UV * MetersPerUV, 0.0) : Rest) / MudScale;
float3 DX = ddx(P), DY = ddy(P);
float M = Mud * saturate(Mask);
if (MudReach > 0.0) { float F = saturate(1.0 - (Rest.y - MudGround) / MudReach); M *= F * F; }
float Clean = max(1.0 - M, 1e-6);
float3 W = float3(0.0, 0.0, 1.0);
if (MudUV <= 0.5)
{
	float3 N2 = LocalN.xzy * LocalN.xzy, N4 = N2 * N2;
	W = N4 * N4 / max(dot(N4, N4), 1e-6);
}
float4 Ly = float4(-1.0, 0.0, 1.0, 0.5);
float Lod = log2(sqrt(max(max(dot(DX, DX), dot(DY, DY)), 1e-16)) * 1024.0), Far = smoothstep(0.5, 3.0, Lod);
// là où beaucoup de paquets tombent, la couche s'accumule : semelle encroûtée, éclats minces plus haut
float Thickness = MudThickness * 3e-3 * (0.6 + 1.6 * M);
[branch] if (W.x > 0.02 && M > 0.0) Md.Plane(MudMap, MudMapSampler, 0u, W.x, Clean, Thickness, Far, P.zy, DX.zy, DY.zy, Ly);
[branch] if (W.y > 0.02 && M > 0.0) Md.Plane(MudMap, MudMapSampler, 1u, W.y, Clean, Thickness, Far, P.xz, DX.xz, DY.xz, Ly);
[branch] if (W.z > 0.02 && M > 0.0) Md.Plane(MudMap, MudMapSampler, 2u, W.z, Clean, Thickness, Far, P.xy, DX.xy, DY.xy, Ly);

// Un saut entre deux taches, ou autour d'une tache pas encore déposée, n'est pas un bord : la pente se mesure sur l'écart borné.
float Cover = saturate(Ly.x / max(fwidth(clamp(Ly.x, -0.06, 0.06)), 1.0 / 255.0) + 0.5);
// Au loin, la carte réduite ne garde que l'ordre moyen : la part salie vaut le réglage, un peu plus là où l'ordre est bas.
Cover = lerp(Cover, saturate(M + M * (1.0 - M) * 3.2 * (0.5 - Ly.w)), Far);
// un film mince laisse voir le support : l'eau sale teinte, une motte cache tout
float Seen = Cover * (1.0 - exp(-Ly.y / 1.2e-4));
// la boue fine sèche avant l'épaisse
float Dry = saturate(MudDryness * 1.6 - saturate(Ly.y / 1.5e-3) * 0.6);
float Open = saturate((Dry - 0.35) / 0.65) * saturate((Ly.y - 7e-4) / 9e-4) * 0.3;
float Crack = Open > 0.01 ? saturate((Open - Ly.z) / max(fwidth(Ly.z), 0.08) + 0.5) : 0.0;
float H = Ly.y * (1.0 - Crack * 0.7);

// relief : pente réelle en mètres par mètre, adoucie vers 45° au plus, éteinte à trois texels par pixel (elle scintillerait) ; une couche épaisse efface la normale de l'hôte
float3 Pos = Parameters.WorldPosition_CamRelative;
float3 SX = ddx(Pos) * 0.01, SY = ddy(Pos) * 0.01, LX = ddx(LocalPosM), LY = ddy(LocalPosM);
float Size2 = max(max(dot(LX, LX), dot(LY, LY)), 1e-16);
float2 DH = float2(ddx(H), ddy(H));
DH *= sqrt(max(dot(SX, SX), dot(SY, SY)) / Size2) / sqrt(1.0 + dot(DH, DH) / Size2) * (1.0 - saturate(sqrt(Size2) * (1024.0 / 3.0) / MudScale));
// nulle à moins d'un pixel du contour, pleine à deux : un bloc de 2 × 2 à cheval sur la marche donnerait des pixels noirs et blancs
DH *= saturate(Ly.x / max(fwidth(Ly.x), 1e-6) - 1.0);
float3 N = normalize(lerp(TransformTangentVectorToWorld(Parameters.TangentToWorld, NormalTS), Parameters.TangentToWorld[2], Seen * saturate(H / 5e-4)));
float3 R1v = cross(SY, N), R2v = cross(N, SX);
float Det = dot(SX, R1v);
float3 WN = abs(Det) * N - sign(Det) * (DH.x * R1v + DH.y * R2v);
WN = dot(WN, WN) > 1e-30 && all(abs(WN) < 1e10) ? normalize(WN) : N;
OutNormal = normalize(TransformWorldVectorToTangent(Parameters.TangentToWorld, WN));

OutCover = Seen;
OutRoughness = lerp(0.28, 0.95, Dry);
return MudColor.rgb * lerp(0.24 + 0.35 * MudColor.rgb, 1.0, Dry) * (abs(frac(Ly.w * 6.0) * 2.0 - 1.0) * 0.3 + 0.85) * (1.0 - Crack * 0.6);
)HLSL");

	/**
	 * Croûte de boue (lot 7.6f), portage de packages/three/src/mudCrust.ts. Au sommet : écart entre le niveau (UV1) et le seuil
	 * donné par la boue, puis poussée le long de la normale, en cm. Entrées : Level, LocalPosM, VertexN et paramètres.
	 */
	inline const TCHAR* MudCrustOffset = TEXT(R"HLSL(
float M = Mud;
if (MudReach > 0.0) { float F = saturate(1.0 - (LocalPosM.z - MudGround) / MudReach); M *= F * F; }
Over = Level.x - lerp(1.5, 0.35, saturate((M - 0.25) / 0.75));
// bord raide puis plateau bosselé ; sous le seuil, le sommet s'enfonce d'un millimètre au plus dans le support
float Push = Over > 0.0 ? Over / (Over + 0.45) + Over * 0.35 : max(Over * 2.5, -0.2);
return VertexN * (Push * MudCrust * 100.0);
)HLSL");

	/**
	 * Couleur et rugosité de la croûte : boue épaisse de `Mud`, plus sombre au bord, grains de terre de 1,8 et 0,7 mm (`grain` de
	 * mudCrust.ts : mêmes valeurs aux mêmes endroits). Entrées : Over, MudDryness, MudColor, LocalPosM. Soil : pente des grains.
	 */
	inline const TCHAR* MudCrustColor = TEXT(R"HLSL(
struct FDropSweatCrust
{
	uint Mix(uint V)
	{
		V = (V ^ (V >> 16u)) * 0x85ebca6bu;
		V = (V ^ (V >> 13u)) * 0xc2b2ae35u;
		return V ^ (V >> 16u);
	}
	float At(uint3 Id, uint X, uint Y, uint Z) { return float(Mix((Id.x + X) * 0x9e3779b1u + (Id.y + Y) * 0x5f356495u + (Id.z + Z) * 0x1b873593u) & 0xffffu) / 65536.0; }
	// (pente, valeur 0..1)
	float4 Grain(float3 P)
	{
		float3 I = floor(P), F = P - I, S = F * F * (3.0 - 2.0 * F), D = 6.0 * F * (1.0 - F);
		uint3 Id = asuint(int3(I));
		float A = At(Id, 0u, 0u, 0u), B = At(Id, 1u, 0u, 0u), C = At(Id, 0u, 1u, 0u), E = At(Id, 1u, 1u, 0u);
		float G = At(Id, 0u, 0u, 1u), H = At(Id, 1u, 0u, 1u), K = At(Id, 0u, 1u, 1u), L = At(Id, 1u, 1u, 1u);
		float K1 = B - A, K2 = C - A, K3 = G - A, K4 = A - B - C + E, K5 = A - C - G + K, K6 = A - B - G + H, K7 = -A + B + C - E + G - H - K + L;
		return float4(D * float3(K1 + K4 * S.y + K6 * S.z + K7 * S.y * S.z, K2 + K5 * S.z + K4 * S.x + K7 * S.z * S.x, K3 + K6 * S.x + K5 * S.y + K7 * S.x * S.y),
			A + K1 * S.x + K2 * S.y + K3 * S.z + K4 * S.x * S.y + K5 * S.y * S.z + K6 * S.z * S.x + K7 * S.x * S.y * S.z);
	}
	float4 Soil(float3 P, float Pixel, float Size, float Height)
	{
		return (Grain(P / Size) - float4(0.0, 0.0, 0.0, 0.5)) * float4((Height / Size).xxx, 1.0) * (1.0 - smoothstep(0.25, 0.7, Pixel / Size));
	}
} Cr;

float Dry = saturate(MudDryness * 1.6 - 0.6);
// repère du glTF (Y vers le haut), en mètres
float3 Rest = LocalPosM.xzy;
float Pixel = sqrt(max(dot(ddx(Rest), ddx(Rest)), dot(ddy(Rest), ddy(Rest))));
float4 Earth = (Cr.Soil(Rest, Pixel, 1.8e-3, 6e-4) + Cr.Soil(Rest, Pixel, 7e-4, 2e-4) * float4(1.0, 1.0, 1.0, 0.6)) * lerp(0.35, 1.0, Dry);
Soil = Earth.xyz;
OutRoughness = lerp(0.28, 0.95, Dry);
return MudColor.rgb * lerp(0.24 + 0.35 * MudColor.rgb, 1.0, Dry) * lerp(0.7, 1.0, saturate(Over * 4.0)) * (1.0 + 0.4 * Earth.w);
)HLSL");

	/**
	 * Relief de la croûte ajouté à celui des taches (NormalTS). La bitangente est recalculée : l'import du glTF échange deux axes,
	 * donc elle vaut −(N × T), quel que soit le signe gardé par le maillage. Entrées : NormalTS, Over, Slope (UV0), MudCrust,
	 * Soil (pente des grains, repère du glTF au repos), LocalN et Level (UV1, y : axe de la tangente de mudCrustGeometry.ts).
	 */
	inline const TCHAR* MudCrustNormal = TEXT(R"HLSL(
float Y = max(Over, 0.0);
float2 S = Slope * ((0.45 / ((Y + 0.45) * (Y + 0.45)) + 0.35) * MudCrust);
float3 RN = normalize(LocalN.xzy), RT = normalize(Level.y > 0.5 ? cross(RN, float3(0.0, 0.0, 1.0)) : float3(RN.z, 0.0, -RN.x));
S += float2(dot(Soil, RT), dot(Soil, cross(RN, RT)));
float3 N = normalize(Parameters.TangentToWorld[2]), T = normalize(Parameters.TangentToWorld[0]);
float3 Bent = normalize(N - T * S.x + cross(N, T) * S.y);
return normalize(NormalTS + TransformWorldVectorToTangent(Parameters.TangentToWorld, Bent) - float3(0.0, 0.0, 1.0));
)HLSL");

	/**
	 * Humidité (PLAN §5.3, §5.4) : 4 lectures `Load` et interpolation bilinéaire faite à la main sur l'humidité
	 * évaluée (jamais sur les instants) ; ancienneté bornée à 4 × RegrowTime puis interpolée (bords de traînée lisses) ;
	 * buée en trois octaves (PLAN §13.3) ; givre (PLAN §13.4) ; normale perturbée (méthode de wetness.ts : gradient
	 * d'écran de la hauteur, pente en mètres par mètre). Entrées : UV, WetMap (texture), NormalWS, LocalPosM (position objet en
	 * mètres), FrostSeed (seuil de gel lu à l'UV), paramètres.
	 * Sortie : (humidité, couverture des gouttelettes, bord des gouttelettes, voile) ; sorties additionnelles WetNormal
	 * (monde), FrostOut (givre, zone gelée, plumes, verglas) et Sparkle (scintillement).
	 * Bruit : gradient 3D haché (pcg3d) au lieu de mx_noise_float de three/tsl : même rôle, valeurs différentes.
	 */
	inline const TCHAR* Wetness = TEXT(R"HLSL(
struct FDropSweatHash
{
	// hash de three/tsl (pcg, shadertoy XlGcRh) : conversion signée puis bits non signés (défini sur UV < 0)
	float H(float Seed)
	{
		uint S = asuint(int(Seed)) * 747796405u + 2891336453u;
		uint W = ((S >> ((S >> 28u) + 4u)) ^ S) * 277803737u;
		return float((W >> 22u) ^ W) * (1.0 / 4294967296.0);
	}
	// finalisation de MurmurHash3 (domaine public), comme `dsMix32` de wetness.ts : mêmes gouttelettes de buée
	uint Mix(uint V)
	{
		V = (V ^ (V >> 16u)) * 0x85ebca6bu;
		V = (V ^ (V >> 13u)) * 0xc2b2ae35u;
		return V ^ (V >> 16u);
	}
	uint3 Pcg3(uint3 V)
	{
		V = V * 1664525u + 1013904223u;
		V.x += V.y * V.z; V.y += V.z * V.x; V.z += V.x * V.y;
		V ^= V >> 16u;
		V.x += V.y * V.z; V.y += V.z * V.x; V.z += V.x * V.y;
		return V;
	}
	float3 Grad(float3 C)
	{
		uint3 R = Pcg3(asuint(int3(C)));
		return float3(R & 0xffffu) / 32767.5 - 1.0;
	}
	// bruit de gradient 3D, environ [−1, 1]
	float Noise(float3 P)
	{
		float3 I = floor(P), F = P - I;
		float3 U = F * F * F * (F * (F * 6.0 - 15.0) + 10.0);
		float N000 = dot(Grad(I), F);
		float N100 = dot(Grad(I + float3(1, 0, 0)), F - float3(1, 0, 0));
		float N010 = dot(Grad(I + float3(0, 1, 0)), F - float3(0, 1, 0));
		float N110 = dot(Grad(I + float3(1, 1, 0)), F - float3(1, 1, 0));
		float N001 = dot(Grad(I + float3(0, 0, 1)), F - float3(0, 0, 1));
		float N101 = dot(Grad(I + float3(1, 0, 1)), F - float3(1, 0, 1));
		float N011 = dot(Grad(I + float3(0, 1, 1)), F - float3(0, 1, 1));
		float N111 = dot(Grad(I + float3(1, 1, 1)), F - float3(1, 1, 1));
		float X0 = lerp(lerp(N000, N100, U.x), lerp(N010, N110, U.x), U.y);
		float X1 = lerp(lerp(N001, N101, U.x), lerp(N011, N111, U.x), U.y);
		return lerp(X0, X1, U.z) * 1.6;
	}
};
FDropSweatHash Hs;

float K = Intensity * (1.0 - Dryness);
float Slow = max(Absorb, 1.0);
float KAbs = Intensity * saturate((1.0 - Dryness) * Slow);
float Cap = max(RegrowTime, 1e-3) * 4.0;
// sorties anticipées uniformes (lot 7.2a) : même branche sur toute la vague, dérivées ddx/ddy valides dedans
bool bFogOn = (MicroDensity * Condensation * K) > 0.0;
bool bFrostOn = Frost > 0.0;
bool bNeedWetMap = (K > 0.0 || KAbs > 0.0) && (WetOverride < 0.0 || bFogOn);

float Wl = 0.0, Al = 0.0, Since = Cap;
[branch] if (bNeedWetMap)
{
	float2 Size;
	WetMap.GetDimensions(Size.x, Size.y);
	float2 P = UV * Size - 0.5;
	float2 I0 = floor(P);
	float2 F = P - I0;
	int2 Hi = int2(Size) - 1;
	int2 C0 = clamp(int2(I0), int2(0, 0), Hi);
	int2 C1 = clamp(int2(I0) + 1, int2(0, 0), Hi);
	float W[4];
	float Sn[4];
	// eau absorbée (lot 6.4b) : même carte, séchage Absorb fois plus long que le film, jamais plus court (wetClocks)
	float Ab[4];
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
		Ab[S] = max(T.b * saturate(1.0 - Age.x / (DryTime * Slow)), T.a * saturate(1.0 - Age.y / (DryTime * Slow)));
		Sn[S] = min(Cap, min(T.b > 0 ? Age.x : 1e6, T.a > 0 ? Age.y : 1e6));
	}
	Wl = lerp(lerp(W[0], W[1], F.x), lerp(W[2], W[3], F.x), F.y);
	float2 G = F * F * F * (F * (F * 6.0 - 15.0) + 10.0);
	Since = lerp(lerp(Sn[0], Sn[1], G.x), lerp(Sn[2], Sn[3], G.x), G.y);
	Al = lerp(lerp(Ab[0], Ab[1], F.x), lerp(Ab[2], Ab[3], F.x), F.y);
}
if (WetOverride >= 0)
{
	Wl = WetOverride; Al = WetOverride;
	// moyenne de l'eau absorbée : rapport des moyennes des deux horloges sur la boucle (absorbedMean)
	if (Loop > 0)
	{
		float2 U = DryTime / Loop * float2(Slow, 1.0);
		float2 Mean = float2(U.x <= 1.0 ? U.x * 0.5 : 1.0 - 0.5 / U.x, U.y <= 1.0 ? U.y * 0.5 : 1.0 - 0.5 / U.y);
		Al = min(WetOverride * (Mean.x / Mean.y), 1.0);
	}
}
float Wet = Wl * K;
// séchage par le jeu retardé comme l'absorption : le film part d'abord (absorbedStrength)
Absorbed = max(Al, AbsorbMin) * KAbs;

)HLSL" // coupure : MSVC refuse une chaîne littérale de plus de 16 Ko (C2026) ; les deux morceaux sont accolés
R"HLSL(
// buée (figures de souffle, PLAN §13.3) : trois octaves de cellules (1,4, 0,6 et 0,25 mm × FogScale) ; une gouttelette
// au plus par cellule, placée n'importe où dans la cellule (lot 6.4e), qui grossit en √âge ;
// les grosses n'apparaissent qu'après un temps plus long ; zone sèche de
// 1,3 r autour d'une gouttelette pour les octaves plus petites ; sous ~3 à 8 pixels par cellule, la gouttelette fond
// dans le voile. Sautée intégralement quand MicroDensity, Condensation ou K vaut 0 (lot 7.2a).
float FogH = 0, Cover = 0, Rim = 0, Veil = 0;
[branch] if (bFogOn)
{
	float MaskVal = MaskMap.Sample(MaskMapSampler, UV).r;
	float FAge = min(FogAge, Since);
	float RT = max(RegrowTime, 1e-3);
	float Pres = Condensation * K * MaskVal;
	float Unres = 0, Free = 1;
	const float OCell[3] = { 1.4e-3, 0.6e-3, 0.25e-3 };
	const float ODens[3] = { 0.45, 0.75, 0.8 };
	const float ORad[3] = { 0.34, 0.36, 0.38 };
	const float OT0[3] = { 0.55, 0.2, 0.0 };
	const float OT1[3] = { 1.0, 0.75, 0.4 };
	// position en mètres ÷ FogScale, et taille du pixel dans la même unité
	float2 FogM = UV * (MetersPerUV / FogScale) * float2(UVStretchU, UVStretchV);
	float2 FogDx = ddx(FogM), FogDy = ddy(FogM);
	float FogPixel = sqrt(max(dot(FogDx, FogDx), dot(FogDy, FogDy)));
	const uint KX = 0x9e3779b1u, KY = 0x5f356495u; // impairs : une graine par cellule
	[unroll] for (int O = 0; O < 3; ++O)
	{
		float2 Q = FogM / OCell[O];
		float Gr = sqrt(saturate((FAge - RT * OT0[O]) / (RT * (OT1[O] - OT0[O]))));
		// les 4 cellules les plus proches suffisent : 1,3 r reste sous une demi-cellule
		float2 Corner = floor(Q - 0.5), Local = Q - Corner;
		uint2 Id = asuint(int2(Corner));
		uint Seed = Id.x * KX + Id.y * KY + uint(O + 1);
		float Dens = MicroDensity * ODens[O];
		float D2 = 1e6, Dome = 0, Area = 0; // D2 : (distance / rayon)²
		[unroll] for (int C = 0; C < 4; ++C)
		{
			// un octet chacun : centre x et y, rayon, présence
			uint H = Hs.Mix(Seed + uint(C & 1) * KX + uint(C >> 1) * KY);
			float4 B = (float4(uint4(H, H >> 8u, H >> 16u, H >> 24u) & 255u) + 0.5) / 256.0;
			float RC = (B.z * ORad[O] * 0.55 + ORad[O] * 0.45) * Gr;
			float R2 = RC * RC * step(B.w, Dens); // 0 : pas de gouttelette
			float2 V = Local - float2(C & 1, C >> 1) - B.xy;
			float E2 = dot(V, V) / max(R2, 1e-8);
			D2 = min(D2, E2);
			Dome = max(Dome, saturate(1.0 - E2) * RC);
			Area += R2 * (3.14 / 4.0);
		}
		float D = sqrt(D2);
		float Present = Pres * Free;
		float Vis = (1.0 - smoothstep(0.12, 0.3, FogPixel / OCell[O])) * LodMask;
		float Inside = step(D, 1.0) * Present;
		// sous ~10 pixels par cellule, pas de relief : il scintillerait
		float Bump = (1.0 - smoothstep(0.04, 0.1, FogPixel / OCell[O])) * Vis;
		FogH = max(FogH, Dome * Present * Bump * FogScale * OCell[O] * 0.7);
		Cover = max(Cover, Inside * Vis);
		Rim = max(Rim, Inside * Vis * smoothstep(0.5, 1.0, D));
		Unres += Present * (1.0 - Vis) * Area;
		Free *= 1.0 - Present * step(D, 1.3);
	}
	// voile : gouttelettes sous le pixel ; se forme en ~0,15 T après le passage d'une goutte ; buée dense seulement
	Veil = Pres * smoothstep(0.2, 0.5, MicroDensity) * saturate(FAge / (RT * 0.15)) * min(0.55 + Unres * 0.6, 1.0) * (1.0 - Cover) * FogVeil;
}

// givre (PLAN §13.4) : front au seuil FrostSeed ; plumes (bruit « en crête » sur deux échelles, ~2 et 0,7 mm) ;
// épaisseur croissante après le passage du front, ajourée ; buée gelée ; verglas sur les traînées mouillées.
// Sauté intégralement quand Frost <= 0 (lot 7.2a).
FrostOut = float4(0.0, 0.0, 0.0, 0.0);
Sparkle = 0.0;
float FrostH = 0.0;
[branch] if (bFrostOn)
{
	float FSeed = FrostSeed.Sample(FrostSeedSampler, UV).r;
	float3 PL = LocalPosM;
	// saturate : le bruit de gradient dépasse parfois 1 en valeur absolue, et pow d'un négatif donne NaN (exp2(log2))
	float R1 = saturate(1.0 - abs(Hs.Noise(PL * 520.0)));
	float R2 = saturate(1.0 - abs(Hs.Noise(PL * 1500.0 + 7.1)));
	float Plume = pow(R1, 3.0) * 0.6 + pow(R2, 4.0) * 0.4;
	float Low = Hs.Noise(PL * 160.0 + 3.3);
	float FQ = Frost - FSeed + Low * 0.03 + (Plume - 0.5) * 0.05;
	float Cov = smoothstep(0.0, 0.04, FQ);
	float Thick = saturate((Frost - FSeed) / 0.35);
	float Patch = smoothstep(-0.4, 0.5, Low);
	float Full = smoothstep(0.15, 0.75, Plume) * 0.55 + Patch * 0.3 + smoothstep(0.35, 0.1, FSeed) * 0.25;
	float Density = Cov * lerp(smoothstep(0.35, 0.8, Plume + Thick * 0.45) * (Thick * 0.6 + 0.4), saturate(Full), smoothstep(0.6, 1.0, Thick));
	FrostOut = float4(Density * (1.0 - Wet * 0.6), Cov, Plume, Cov * Wet);
	FrostH = FrostOut.x * Plume * 2.5e-4;
	// scintillement : une facette sur ~70 par cellule de 0,3 mm s'allume pour une direction de vue donnée
	float3 SC = floor(PL * 3000.0);
	float3 VQ = floor(-Parameters.CameraVector * 7.0);
	Sparkle = step(0.986, Hs.H(abs(SC.x * 12.9 + SC.y * 78.2 + SC.z * 37.7 + VQ.x * 3.1 + VQ.y * 5.7 + VQ.z * 9.3) + 0.5)) * FrostOut.x;
}

// normale : pente réelle de la hauteur, en mètres par mètre (lot 7.3a), comme wetness.ts
float3 N = normalize(NormalWS);
WetNormal = N;
[branch] if ((K > 0.0 && (WetOverride < 0.0 || bFogOn)) || bFrostOn)
{
	float3 Pos = Parameters.WorldPosition_CamRelative;
	float3 SX = ddx(Pos) * 0.01, SY = ddy(Pos) * 0.01;
	float3 LX = ddx(LocalPosM), LY = ddy(LocalPosM);
	// pixel sur la surface, en mètres du maillage, et échelle du support dans la scène
	float Size2 = max(max(dot(LX, LX), dot(LY, LY)), 1e-16);
	float Scale = sqrt(max(dot(SX, SX), dot(SY, SY)) / Size2);
	// plumes du givre : relief en très gros plan seulement, au-delà il donne des blocs de 2 × 2 pixels qui scintillent
	float Plumes = 1.0 - smoothstep(3e-5, 8e-5, sqrt(Size2));
	float Height = FogH + FrostH * Plumes;
	float2 DH = float2(ddx(Height), ddy(Height));
	// pente du film (lot 7.3a) : B-spline quadratique sur 9 texels, dérivée exacte. Une interpolation sur 4 texels laissait
	// voir la carte : bords en escalier. Sous un texel par pixel, la pente est moyennée. Sous la buée revenue, plus de film.
	[branch] if (K > 0.0 && WetOverride < 0.0 && FilmHeight > 0.0)
	{
		float2 Size;
		WetMap.GetDimensions(Size.x, Size.y);
		float2 P = UV * Size, PX = ddx(P), PY = ddy(P);
		float2 C = floor(P), F = P - C - 0.5, Lo = 0.5 - F, Up = 0.5 + F;
		float2 Wt[3] = { Lo * Lo * 0.5, 0.75 - F * F, Up * Up * 0.5 };
		float2 Dw[3] = { -Lo, -2.0 * F, Up };
		float2 G = 0;
		[unroll] for (int S = 0; S < 9; ++S)
		{
			int X = S % 3, Y = S / 3;
			float4 T = WetMap.Load(int3(clamp(int2(C) + int2(X, Y) - 1, int2(0, 0), int2(Size) - 1), 0));
			float2 Age = Time - T.rg * Loop;
			if (Loop > 0) Age -= Loop * floor(Age / Loop);
			float Film = max(T.b * saturate(1.0 - Age.x / DryTime), T.a * saturate(1.0 - Age.y / DryTime));
			G += float2(Dw[X].x * Wt[Y].y, Wt[X].x * Dw[Y].y) * Film;
		}
		float Fade = max(sqrt(max(dot(PX, PX), dot(PY, PY))), 1.0);
		DH += float2(dot(G, PX), dot(G, PY)) * (FilmHeight * 2e-4 * K / Fade * (1.0 - max(Cover, saturate(Veil * 2.0))));
	}
	DH *= Scale;
	float3 R1v = cross(SY, N);
	float3 R2v = cross(N, SX);
	float Det = dot(SX, R1v);
	float3 Grad = sign(Det) * (DH.x * R1v + DH.y * R2v);
	float3 WN = abs(Det) * N - Grad;
	// repli sur la normale géométrique si le repère d'écran dégénère (dérivées nulles ou non finies)
	WetNormal = dot(WN, WN) > 1e-30 && all(abs(WN) < 1e10) ? normalize(WN) : N;
}
return float4(Wet, Cover, Rim, Veil);
)HLSL");

	/**
	 * Application aux attributs : couleur (sortie principale), rugosité, vernis et sa rugosité, émissif (sorties
	 * additionnelles). Humidité, puis buée (voile éclairci et mat, gouttelettes à bord sombre et cœur clair), puis givre
	 * (blanc rugueux, buée gelée en grains, verglas lisse, scintillement), comme wetness.ts.
	 */
	inline const TCHAR* WetApply = TEXT(R"HLSL(
float Wet = Sample.x, Cover = Sample.y, Rim = Sample.z, Veil = Sample.w;
float Amt = FrostS.x, Frozen = FrostS.y, Glaze = FrostS.w;
float R = lerp(lerp(lerp(Roughness, WetRoughness, Wet), 0.55, Veil), 0.03, Cover);
OutRoughness = lerp(lerp(R, 0.75, Amt), 0.06, Glaze * 0.8);
float Coat = max(ClearCoat, Wet * FilmCoat) * (1.0 - Veil * 0.85);
OutClearCoat = max(Coat * (1.0 - Amt), Glaze);
OutClearCoatRoughness = lerp(ClearCoatRoughness, 0.05, Wet);
OutEmissive = float3(1.4, 1.45, 1.6) * Sparkle * Intensity;
float3 C = BaseColor * lerp(1.0, Darken, Absorbed * Porosity);
C = lerp(C, float3(0.62, 0.64, 0.66), Veil * 0.32) * lerp(1.0, lerp(1.18, 0.5, Rim), Cover);
C = lerp(lerp(C, float3(0.9, 0.93, 0.97), Frozen * Cover * 0.3 * (1.0 - Amt)), float3(0.84, 0.88, 0.93), Amt * 0.7) + Glaze * 0.06;
return C;
)HLSL");

	/**
	 * Forme d'une goutte selon sa taille (PLAN §13.1, contrat docs/SHAPE.md, port de dropShapePoint de
	 * packages/three/src/dropShape.ts), au sommet : calotte de rayon R aplatie par la gravité normale (hauteur de
	 * flaque 2 ℓc sin(θ/2)), anneaux tirés vers rhoMax, arrière allongé et resserré en coin, hauteur basculée et
	 * pendante, affaissement le long de la pente borné à 0,35 a ; goutte gelée : +9 % de hauteur et pointe à l'apex.
	 * Calotte unité générée (UV.x = s de 0 à l'apex à 1 au bord, UV.y = azimut / 2π). Données par instance (composant) :
	 * fondu, pendant, graine, asymétrie, étirement, rayon de contact A (unités de la trame), gel. A = 0 (Niagara, sans
	 * données par instance) ou goutte en vol : pas de déformation. Renvoie le décalage en espace d'instance (la
	 * transformation d'instance de ComputeDropTransform reste celle de l'ancienne calotte étirée, pour les bornes) ;
	 * sorties additionnelles ShapeN (normale monde) et RimFz (bord, gel 0..2, part de lentille 0..1).
	 */
	inline const TCHAR* DropWPO = TEXT(R"HLSL(
ShapeN = normalize(VertexN);
// lentille (lot 6.4d.4) : 1 en vol, selon la pendance sinon
RimFz = float3(saturate(UV.x * UV.x), 0, Falling > 0.5 ? 1.0 : 0.0);
float A = CA;
if (Falling > 0.5 || A <= 0) return float3(0, 0, 0);
float3 Tw = normalize(AxisX), Bw = normalize(AxisY), Nw = normalize(AxisZ);
float GT = dot(Gravity, Tw), GB = dot(Gravity, Bw), GN = dot(Gravity, Nw);
float Seed = CSeed, St = max(1.0, CStretch), Pend = CPend, Asym = CAsym;
float Fz = saturate(CFrozen);
// grandeurs par goutte (dropShapeConsts)
float Theta = clamp(radians(ContactDeg) * (1.0 + (Seed - 0.5) * 0.25), 0.05, 3.0);
float SinT = sin(Theta), CosT = cos(Theta);
float R = A / SinT;
float H0 = R * (1.0 - CosT);
float Hp = 2.0 * Capillary * sin(Theta * 0.5);
float Cc = max(0.0, -GN) / Hp;
float Qa = H0 * Cc;
float Fa = pow(1.0 + Qa * Qa * Qa * Qa, -0.25);
float H1 = H0 * Fa, Loss = 1.0 - Fa;
float RhoMax = Theta <= 1.5707963 ? A : R;
float Stt = length(float2(GT, GB));
float Bo = (A / Capillary) * (A / Capillary);
// pendante : l'allongement suit la gravité, pas la normale (sous un plafond, les deux se confondent)
float Gl = max(length(float2(Stt, GN)), 1e-9);
float EPend = 1.2 * Pend / Gl;
float EN = EPend * max(0.0, GN), ET = EPend * Stt;
float HF = H1 * (1.0 + EN);
float Ks = min(0.5 * Sag * Bo * Stt, 0.35 * A / max(HF, 1e-9));
float2 Dd = Stt > 1e-9 ? float2(GT, GB) / Stt : float2(0, 0);
// retenue au bord d'un surplomb, une goutte oscille en travers de la pente : elle ne traîne pas de queue
float Glide = 1.0 - saturate(2.0 * GN / Gl) * saturate(3.0 * Stt / Gl) * (1.0 - saturate(1.5 * Dd.x));
float StP = 1.0 + (St - 1.0) * Glide;
// point du dôme (dropShapePoint)
float S = saturate(UV.x);
float Az = UV.y * 6.28318530718;
float Ca = cos(Az), Sa = sin(Az);
float Ey = 1.0 + (Seed - 0.5) * 0.12;
float Phi = S * Theta;
float Rho0 = R * sin(Phi), Z0 = R * (cos(Phi) - CosT);
float Drho0 = R * cos(Phi) * Theta, Dz0 = -R * sin(Phi) * Theta;
float Qz = Z0 * Cc;
float Ff = pow(1.0 + Qz * Qz * Qz * Qz, -0.25);
float M = sin(3.14159265 * S), Dm = 3.14159265 * cos(3.14159265 * S);
float Rho = Rho0 + (RhoMax - Rho0) * Loss * M;
float Zz = Z0 * Ff;
float Drho = Drho0 * (1.0 - Loss * M) + (RhoMax - Rho0) * Loss * Dm;
float Ff2 = Ff * Ff;
float Dz = Ff2 * Ff2 * Ff * Dz0;
float L = max(length(float2(Drho, Dz)), 1e-12);
float Nr = -Dz / L, Nzp = Drho / L;
// goutte gelée (PLAN §13.4) : +9 % de hauteur et pointe conique à l'apex
float TipW = saturate(1.0 - S / 0.3);
Zz = Zz * (1.0 + 0.09 * Fz) + Fz * 0.15 * H1 * TipW * TipW;
Nr += Fz * 0.37 * TipW * Nzp;
float Lt = max(length(float2(Nr, Nzp)), 1e-9);
Nr /= Lt; Nzp /= Lt;
float Rim = saturate(1.0 - (Nzp - CosT) / max(1.0 - CosT, 1e-4));
float X = Rho * Ca, Y = Rho * Sa * Ey;
float Nx = Nr * Ca, Ny = Nr * Sa / Ey, Nz = Nzp;
// glisse : arrière allongé et resserré en coin au-delà d'un étirement de 1,3
float Sx = X < 0 ? StP : 1.0;
float Corner = X < 0 ? min(0.7, max(0.0, (StP - 1.3) / 0.9)) * pow(min(1.0, -X / A), 1.5) : 0.0;
X *= Sx; Y *= 1.0 - Corner;
Nx /= Sx; Ny /= max(1.0 - Corner, 0.05);
// hauteur basculée vers l'avant, pendante : allongement et col
float Tilt = max(0.2, 1.0 + Asym * Glide * (X / Sx) / A);
float Sz = (1.0 + EN) * Tilt;
float Neck = 1.0 - 0.25 * Pend * Zz / max(H1, 1e-9);
X *= Neck; Y *= Neck;
float Zf = Zz * Sz;
Nx /= Neck; Ny /= Neck; Nz /= Sz;
// affaissement (Ks) et retombée d'une goutte pendante (ET), le long de la pente
float Qp = ET * Zz / max(H1, 1e-9);
float Shift = Ks * Zf + Qp * Zz;
X += Dd.x * Shift; Y += Dd.y * Shift;
Nz -= (Ks + 2.0 * Qp / Sz) * (Dd.x * Nx + Dd.y * Ny);
float3 Nl = normalize(float3(Nx, Ny, Nz));
ShapeN = normalize(Tw * Nl.x + Bw * Nl.y + Nw * Nl.z);
RimFz = float3(Rim, clamp(CFrozen, 0.0, 2.0), smoothstep(0.2, 0.8, Pend));
// espace d'instance de ComputeDropTransform : calotte dessinée (angle DrawnDeg) mise à l'échelle
// (A (1 + étirement) / 2, A · Ey, A · Hr · (1 + 1,2 pendant)), centre reculé de A (étirement − 1) / 2
float ThC = radians(clamp(ContactDeg * (1.0 + (Seed - 0.5) * 0.25), 5.0, 175.0));
float ThD = radians(clamp(DrawnDeg, 5.0, 175.0));
float Hr = ((1.0 - cos(ThC)) / sin(ThC)) / ((1.0 - cos(ThD)) / sin(ThD));
float3 Pl = float3((X + A * (St - 1.0) * 0.5) / (A * (1.0 + St) * 0.5), Y / (A * Ey), Zf / (A * Hr * (1.0 + 1.2 * Pend)));
return Pl - LocalPos;
)HLSL");

	/**
	 * Goutte : bord (0 à l'apex, 1 au contact ; UV.x = s du dôme généré, bord ≈ s²), fausse caustique (croissant
	 * près du bord, du côté opposé à la projection de la lumière dans le plan du support), côté lumière (−1 à l'opposé,
	 * +1 côté lumière) et angle de vue du support N·V (lot 6.4a, référence commune avec dropMaterial.ts).
	 * Axes d'instance en monde : AxisX = direction du mouvement T, AxisY = B, AxisZ = normale du support N.
	 * Sortie : (bord, caustique, côté, N·V) ; sortie additionnelle SceneUV : UV de vue où lire le fond (nœud
	 * SceneColor), loupe de dropMaterial.ts.
	 * La réfraction d'Unreal (passe de distorsion) n'est pas utilisée : elle relit la couleur de scène après la
	 * translucidité, goutte comprise, et déplace hors de la silhouette l'éclairage de la goutte elle-même
	 * (DeferredShadingRenderer.cpp, r.Translucency.StandardSeparated à 0 par défaut).
	 */
	inline const TCHAR* DropShape = TEXT(R"HLSL(
float Rim = Falling > 0.5 ? 0.5 : RimIn;
float3 N = normalize(AxisZ);
float3 T = normalize(AxisX);
float3 B = normalize(AxisY);
float Az = UV.y * 6.28318530718;
float3 Side = T * cos(Az) + B * sin(Az);
float3 L = normalize(LightDir);
float Ln = dot(L, N);
float3 Lt = L - N * Ln;
float LtLen = max(length(Lt), 1e-6);
float LtMask = smoothstep(0.02, 0.3, LtLen);
float SideProj = clamp(dot(Side, Lt) / LtLen, -1.0, 1.0);
float Away = saturate(-SideProj);
float Caustic = Falling > 0.5 ? 0.0 : Away * Away * saturate(Ln) * LtMask;
float SideDot = Falling > 0.5 ? 0.0 : SideProj * LtMask;
float NdotV = Falling > 0.5 ? 0.0 : saturate(dot(N, Parameters.CameraVector));
// loupe de dropMaterial.ts : fond lu en screenUV - (n.x P00, -n.y P11) × a / profondeur × 0,5 × Refract
// (repère vue d'Unreal : x à droite, y en haut, comme celui de Three.js ; UV de vue vers le bas dans les deux)
float A = length(AxisY); // rayon de contact (largeur de l'instance, à la variation de graine près)
// lentille (lot 6.4d.4, docs/SHAPE.md) : pendante ou en vol, la goutte lit au-delà de son centre, le fond s'inverse
float S = A / max(Depth, 1e-3) * 0.5 * Refract * lerp(1.0, Lens, LensIn);
float3 NV = normalize(TransformWorldVectorToView(ShapeNWS));
float2 P = float2(ResolvedView.ViewToClip[0][0], ResolvedView.ViewToClip[1][1]);
SceneUV = GetViewportUV(Parameters) - float2(NV.x * P.x, -NV.y * P.y) * S;
// hors de l'écran : image en miroir, sans la traînée du pixel de bord
SceneUV = 1.0 - abs(1.0 - abs(SceneUV));
return float4(Rim, Caustic * smoothstep(0.45, 0.9, Rim), SideDot, NdotV);
)HLSL");

	/**
	 * Couleur de la plante de démonstration (port de plantColorNode dans apps/studio/src/plant.ts) : limbe vert
	 * soutenu dessus, plus pâle dessous ; nervure médiane et nervures secondaires inclinées vers la pointe ; tige et
	 * pétioles vert-brun ; grain de bruit 3D en espace objet (mètres). Entrées : LeafST = UV1 (s le long de la
	 * nervure 0..1, t en travers −1..1), LeafFace = UV2 (face : 1 dessus, −1 dessous, 0 tige/pétiole), LocalPosM.
	 */
	inline const TCHAR* LeafColor = TEXT(R"HLSL(
struct FDropSweatLeafHash
{
	uint3 Pcg3(uint3 V)
	{
		V = V * 1664525u + 1013904223u;
		V.x += V.y * V.z; V.y += V.z * V.x; V.z += V.x * V.y;
		V ^= V >> 16u;
		V.x += V.y * V.z; V.y += V.z * V.x; V.z += V.x * V.y;
		return V;
	}
	float3 Grad(float3 C)
	{
		uint3 R = Pcg3(asuint(int3(C)));
		return float3(R & 0xffffu) / 32767.5 - 1.0;
	}
	float Noise(float3 P)
	{
		float3 I = floor(P), F = P - I;
		float3 U = F * F * F * (F * (F * 6.0 - 15.0) + 10.0);
		float N000 = dot(Grad(I), F);
		float N100 = dot(Grad(I + float3(1, 0, 0)), F - float3(1, 0, 0));
		float N010 = dot(Grad(I + float3(0, 1, 0)), F - float3(0, 1, 0));
		float N110 = dot(Grad(I + float3(1, 1, 0)), F - float3(1, 1, 0));
		float N001 = dot(Grad(I + float3(0, 0, 1)), F - float3(0, 0, 1));
		float N101 = dot(Grad(I + float3(1, 0, 1)), F - float3(1, 0, 1));
		float N011 = dot(Grad(I + float3(0, 1, 1)), F - float3(0, 1, 1));
		float N111 = dot(Grad(I + float3(1, 1, 1)), F - float3(1, 1, 1));
		float X0 = lerp(lerp(N000, N100, U.x), lerp(N010, N110, U.x), U.y);
		float X1 = lerp(lerp(N001, N101, U.x), lerp(N011, N111, U.x), U.y);
		return lerp(X0, X1, U.z) * 1.6;
	}
};
FDropSweatLeafHash Hs;
float S = LeafST.x;
float At = abs(LeafST.y);
float Face = LeafFace.x;
float Midrib = 1.0 - smoothstep(0.0, 0.05, At);
float LatD = max(0.0, abs(frac((S - At * 0.32) * 11.0) - 0.5) - 0.42);
float Lateral = (1.0 - smoothstep(0.0, 0.08, LatD)) * smoothstep(0.02, 0.12, At) * (1.0 - smoothstep(0.8, 1.0, At));
float Veins = max(Midrib, Lateral * 0.6);
float3 Top = float3(0.03, 0.09, 0.018);
float3 Under = float3(0.08, 0.15, 0.045);
float3 Stem = float3(0.07, 0.1, 0.03);
float3 Blade = lerp(Under, Top, saturate(Face * 0.5 + 0.5));
float IsLeaf = saturate(abs(Face));
float Grain = 1.0 + clamp(Hs.Noise(LocalPosM * 900.0), -1.0, 1.0) * 0.12;
float3 LeafCol = lerp(Blade, float3(0.14, 0.22, 0.06), Veins * 0.6) * Grain;
return lerp(Stem * Grain, LeafCol, IsLeaf);
)HLSL");
}
