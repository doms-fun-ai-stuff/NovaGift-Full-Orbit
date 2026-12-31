import type { MeshStandardMaterial } from 'three';

// Work in local units so the nap stays attached when a lid moves. Filter
// the finer threads by pixel footprint to avoid shimmer on small previews.
function textile(quilted: boolean): MeshStandardMaterial['onBeforeCompile'] {
  return (shader) => {
    const varying = 'varying vec3 clothPoint; varying vec3 clothAxis;\n';
    shader.vertexShader =
      varying +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nclothPoint=position; clothAxis=normal;'
      );
    shader.fragmentShader =
      varying +
      shader.fragmentShader.replace(
        '#include <color_fragment>',
        `
      #include <color_fragment>
      vec3 p = clothPoint;
      vec2 uv = abs(clothAxis.y) > .58 ? p.xz : vec2(p.x+p.z,p.y);
      float pixel = max(length(fwidth(p)),.0001);
      vec3 hash = fract(floor(270.*p)*vec3(.1031,.1030,.0973));
      hash += dot(hash, hash.yxz+33.33);
      float nap = fract((hash.x+hash.y)*hash.z)-.5;
      float weave = sin(440.*(uv.x-uv.y))*sin(425.*(uv.x+uv.y));
      float sheen = pow(1.-abs(dot(normalize(vNormal),normalize(vViewPosition))),3.);
      diffuseColor.rgb *= .98+.21*nap+.09*weave*(1.-smoothstep(.006,.025,pixel))+.32*sheen;
      ${
        quilted
          ? `
        vec2 q = vec2(uv.x+uv.y,uv.x-uv.y) * 3.4;
        vec2 cell = abs(fract(q)-.5);
        float seam = min(cell.x,cell.y);
        float shadow = 1.-smoothstep(.008,.06+2.*pixel,seam);
        float stud = 1.-smoothstep(.02,.045+3.*pixel,length(cell));
        float quilting = 1.-smoothstep(.025,.055,pixel);
        diffuseColor.rgb *= 1.-.26*shadow*quilting;
        diffuseColor.rgb += vec3(.15,.105,.071)*stud*quilting;
      `
          : `
        diffuseColor.rgb *= .72+.33*smoothstep(.05,.85,abs(clothPoint.y));
      `
      }
      `
      );
  };
}

export const velvetFinish = textile(false);
export const damask = textile(true);
