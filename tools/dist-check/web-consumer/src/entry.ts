// Point d'entrée : ?pair=<glb>,<dsweat> relit un couple quelconque (lot 6.3b, tools/dist-check/run-pipeline.mjs),
// sinon la scène témoin à trois supports des jalons 6.0 et 6.1.
if (new URLSearchParams(location.search).has('pair')) await import('./pair');
else await import('./main');
export {};
