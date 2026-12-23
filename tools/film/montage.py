"""Monte les images de tools/film/film.mjs côte à côte (WebGPU, Unreal, WebGL2) : <dossier>.mp4 (H.264 de Windows) à 30 images par seconde,
une planche de six instants et la plus grande différence d'une image à la suivante dans chaque moteur (coupure, saut)."""
import sys
from pathlib import Path
import cv2
import numpy as np

NOMS = {'webgpu': 'WebGPU', 'ue': 'Unreal 5.9', 'webgl2': 'WebGL2'}
dossier = Path(sys.argv[1])
pistes = {m: sorted((dossier / m).glob('f*.[jp][pn]g')) for m in NOMS if (dossier / m).is_dir()}
pistes = {m: p for m, p in pistes.items() if p}
n = min(len(p) for p in pistes.values())
L, H, B = 800, 500, 28
video = cv2.VideoWriter(str(dossier) + '.mp4', cv2.CAP_MSMF, cv2.VideoWriter_fourcc(*'H264'), 30, (L * len(pistes), H + B))
if not video.isOpened():
    sys.exit('OpenCV sans encodeur H.264 (Media Foundation)')
avant, sauts, planche = {}, {m: [] for m in pistes}, []
for i in range(n):
    rang = []
    for m, p in pistes.items():
        im = cv2.resize(cv2.imread(str(p[i])), (L, H), interpolation=cv2.INTER_AREA)
        g = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY).astype(np.float32)
        if m in avant:
            sauts[m].append(float(np.abs(g - avant[m]).mean()))
        avant[m] = g
        bande = np.full((B, L, 3), 24, np.uint8)
        cv2.putText(bande, f'{NOMS[m]}  image {i}', (8, 20), cv2.FONT_HERSHEY_SIMPLEX, .55, (235, 235, 235), 1, cv2.LINE_AA)
        rang.append(np.vstack([bande, im]))
    rang = np.hstack(rang)
    video.write(rang)
    if i in {round(k * (n - 1) / 5) for k in range(6)}:
        planche.append(rang)
video.release()
cv2.imwrite(str(dossier) + '.jpg', np.vstack(planche), [cv2.IMWRITE_JPEG_QUALITY, 88])
resume = ', '.join(f'{NOMS[m]} médiane {np.median(s):.2f} max {max(s):.2f} à {int(np.argmax(s)) + 1}' for m, s in sauts.items())
print(f'{dossier.name} : {n} images, différence entre images {resume}')
