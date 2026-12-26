"""Monte les images de tools/film/film.mjs côte à côte (WebGPU, Unreal, WebGL2) : <dossier>.mp4 (H.264 de Windows) à 30 images par seconde,
une planche de six instants et la plus grande différence d'une image à la suivante dans chaque moteur (coupure, saut)."""
import argparse
import sys
from tempfile import TemporaryDirectory
from pathlib import Path
import cv2
import numpy as np

NOMS = {'webgpu': 'WebGPU', 'ue': 'Unreal 5.9', 'webgl2': 'WebGL2'}
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('dossier', type=Path)
parser.add_argument('--engines', nargs='+', choices=NOMS)
parser.add_argument('--frames', type=int)
args = parser.parse_args()
dossier = args.dossier
moteurs = args.engines or [m for m in NOMS if (dossier / m).is_dir()]
if not moteurs:
    sys.exit(f'{dossier} : aucune piste')

# Vérifier les numéros avant de créer le film. Deux pistes de même longueur peuvent avoir des trous différents.
pistes = {}
n = args.frames
for m in NOMS:
    if m not in moteurs:
        continue
    fichiers = sorted(p for p in (dossier / m).glob('f*') if p.suffix.lower() in ('.png', '.jpg'))
    if n is None:
        n = len(fichiers)
    if n < 2 or len(fichiers) != n:
        sys.exit(f'{dossier.name} / {m} : {len(fichiers)} images, attendu {n} (minimum 2)')
    for i, fichier in enumerate(fichiers):
        if fichier.stem != f'f{i:04d}':
            sys.exit(f'{dossier.name} / {m} : attendu f{i:04d}, trouvé {fichier.name}')
    pistes[m] = fichiers

L, H, B = 800, 500, 28
# Un échec de lecture ou d'encodage laisse intacts les derniers résultats complets.
with TemporaryDirectory(dir=dossier) as tmp:
    film = Path(tmp) / 'film.mp4'
    apercu = Path(tmp) / 'planche.jpg'
    video = cv2.VideoWriter(str(film), cv2.CAP_MSMF, cv2.VideoWriter_fourcc(*'H264'), 30, (L * len(pistes), H + B))
    if not video.isOpened():
        sys.exit('OpenCV sans encodeur H.264 (Media Foundation)')
    avant, sauts, planche = {}, {m: [] for m in pistes}, []
    try:
        for i in range(n):
            rang = []
            for m, p in pistes.items():
                image = cv2.imread(str(p[i]))
                if image is None:
                    sys.exit(f'Image illisible : {p[i]}')
                im = cv2.resize(image, (L, H), interpolation=cv2.INTER_AREA)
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
    finally:
        video.release()
    lecture = cv2.VideoCapture(str(film))
    try:
        compte = int(lecture.get(cv2.CAP_PROP_FRAME_COUNT))
        if not lecture.isOpened() or compte != n:
            sys.exit(f'{dossier.name} : vidéo de {compte} images, attendu {n}')
    finally:
        lecture.release()
    if not cv2.imwrite(str(apercu), np.vstack(planche), [cv2.IMWRITE_JPEG_QUALITY, 88]):
        sys.exit(f'{dossier.name} : écriture de la planche impossible')
    film.replace(str(dossier) + '.mp4')
    apercu.replace(str(dossier) + '.jpg')
resume = ', '.join(f'{NOMS[m]} médiane {np.median(s):.2f} max {max(s):.2f} à {int(np.argmax(s)) + 1}' for m, s in sauts.items())
print(f'{dossier.name} : {n} images, différence entre images {resume}')
