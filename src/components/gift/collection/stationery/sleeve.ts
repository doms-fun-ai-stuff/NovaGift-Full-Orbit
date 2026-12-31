import { UniformsLib, UniformsUtils, type ShaderMaterial } from 'three';
// Three's directional PCF map follows the actual moving folds, seal and
// ornamentation. A little blue bounce keeps the shadows luminous.
export function receive(mat: ShaderMaterial, strength = 0.44) {
  mat.lights = true;
  mat.uniforms = { ...UniformsUtils.clone(UniformsLib.lights), ...mat.uniforms };
  mat.vertexShader =
    `
   #include <common>
   #include <shadowmap_pars_vertex>
 ` +
    mat.vertexShader.replace(
      'gl_Position=projectionMatrix*p;',
      `
   vec4 worldPosition=modelMatrix*vec4(position,1.);
   vec3 transformedNormal=normalV;
   #include <shadowmap_vertex>
   gl_Position=projectionMatrix*p;
 `
    );
  mat.fragmentShader =
    `
   #include <common>
   #include <packing>
   uniform bool receiveShadow;
   #include <shadowmap_pars_fragment>
   #include <shadowmask_pars_fragment>
 ` +
    mat.fragmentShader.replace(
      'gl_FragColor=vec4(col,1.);',
      `
   float shadowLoss=smoothstep(.13,.45,light)*(1.-getShadowMask())*${strength.toFixed(3)};
   col*=1.-vec3(1.,.95,.81)*shadowLoss;
   gl_FragColor=vec4(col,1.);
 `
    );
  return mat;
}
