import { Mesh, type Group, type Texture, type ShaderMaterial } from 'three';
import { receive } from './sleeve';
import { fibres, finish } from './stock';
import { emboss } from './press';
import { frontPlate, reversePlate } from './engraving';

const cotton = `
  float edgeD=min(1.99-abs(p.x),1.242-abs(p.y));
  float pressure=1.-smoothstep(.006,.175,edgeD);
  float pearl=strip(band+.46,.38)+.54*strip(band-.77,.29);
  float lint=grain+.42*(texture2D(fibre,p*2.83).r-.5);
  float crease=.032*strip(edgeD-.135,.029)-.032*strip(edgeD-.11,.021);
  float sideLight=.53+.52*light+.08*pearl-.132*pressure+crease;
  vec3 royal=mix(vec3(.057,.122,.372),vec3(.351,.473,.937),.58-.154*p.x+.132*p.y);
  vec3 lustre=vec3(.091,.112,.145)*pearl;
  vec3 trim=mix(vec3(.477,.504,.65),vec3(1.1,1.04,.9),.32+.37*satin+.47*sheen+.13*light);
  vec2 pos=p/vec2(4.,2.5)+.5;
  vec3 mark=texture2D(plate,pos).rgb;
  float ridge=texture2D(plate,pos-vec2(.00097,-.00199)).r;
  float hair=texture2D(plate,pos+vec2(.00092,-.0018)).b;
  float flank=1.-smoothstep(.023,.045,abs(axis.z));
  float release=1.-smoothstep(0.,.215,time);
  float closeDown=1.-smoothstep(.17,.34,time);
  float d=length(p-vec2(.017,-.109));
  float touch=1.-.49*(1.-smoothstep(.282,.36,d))*release;
  float cut=p.y+.543-.796*sqrt(p.x*p.x+.152);
  float pocket=p.y-.13+.681*sqrt(p.x*p.x+.04);
  float shadow=1.-.43*exp(-max(0.,-cut)*13.)*closeDown;
  float piping=1.-smoothstep(.002,.006,abs(edgeD-.095));
  vec3 thickness=vec3(.085,.157,.433)*(.72+.48*light)+.125*lint;
`;
const printed = `
  col+=.078*(mark.b-hair)+mark.b*vec3(.072,.095,.158);
  col*=1.-ridge*.44;
  col=mix(col,trim,mark.r);
  col=mix(col,thickness,flank);
`;
const liner = `
  float printMask=texture2D(lining,pos).a;
  col=mix(vec3(.675,.751,.93),vec3(.983,.935,.918),.48+.27*satin+.172*p.y);
  col*=liningTint;
  col=mix(col,trim*vec3(.7,.77,1.),.65*printMask)+.112*grain;
`;
export function holoBlue(root: Group) {
  const grain = fibres(),
    front = frontPlate(),
    back = reversePlate(),
    lining = emboss('lining'),
    writing = emboss('note');
  const materials = new Set<ShaderMaterial>();
  function dress(name: string, body: string, plate: Texture = front, strength = 0.43) {
    const mesh = root.getObjectByName(name) as Mesh;
    const mat = receive(finish(grain, body, plate), strength);
    mat.uniforms.lining = { value: lining };
    mat.fragmentShader = 'uniform sampler2D lining;\n' + mat.fragmentShader;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.material = mat;
    materials.add(mat);
  }
  // Turn the reverse into reading coordinates before looking up the die.
  dress(
    'Shell_Reverse',
    'p.x=-p.x;' +
      cotton +
      `
   if(axis.z<-.25){
     float radius=length(p-vec2(0.,.153));
     float pressed=strip(radius-.386,.016);
     float low=1.-smoothstep(.363,.415,radius);
     col=royal*sideLight+lustre+.157*lint;
     col*=1.-.36*low-.14*pressed;
     col+=.061*strip(radius-.411,.008);
     col*=.825+.175*smoothstep(.018,.134,edgeD);
     ${printed}
   } else if(axis.z>.25){${liner}}else col=thickness;
 `,
    back
  );
  dress('Shell_Selvedge', 'col=vec3(.133,.203,.507)*(.64+.46*light)+.115*grain;');
  dress(
    'Shell_Wings',
    cotton +
      `
   float tucked=1.-.47*exp(-max(0.,pocket)*24.);
   col=royal*sideLight+lustre+.17*lint;
   col=mix(col,trim,piping*.75);
   ${printed}
   col*=shadow*touch*tucked;
 `
  );
  dress(
    'Shell_Pocket',
    cotton +
      `
   float roll=exp(-abs(pocket)*6.4);
   col=(royal*vec3(.83,.886,.931)+vec3(.196,.20,.235)*roll)*sideLight+lustre+.175*lint;
   col+=.058*strip(pocket+.031,.022);
   float rule=1.-smoothstep(.003,.009,abs(pocket+.047));
   float accent=1.-smoothstep(.0014,.0042,abs(pocket+.072));
   col=mix(col,trim,max(rule,max(piping,.71*accent)));
   ${printed}
   col*=shadow*touch;
 `
  );
  dress(
    'Flap_Folded',
    'p.y+=1.242;' +
      cotton +
      `
   if(axis.z>.29){
     vec3 iris=mix(vec3(.116,.214,.548),vec3(.59,.676,1.),.43-.195*p.x+.297*p.y);
     float roundEdge=.061*strip(cut-.023,.028)-.092*strip(cut-.069,.015);
     float thin=1.-smoothstep(.001,.004,abs(cut-.094));
     float foil=1.-smoothstep(.004,.011,abs(cut-.064));
     col=iris*sideLight+lustre+.158*lint+roundEdge;
     col=mix(col,trim,max(.68*thin,foil));
     ${printed}
     col*=touch;
   }else if(axis.z<-.29){${liner}}else col=mix(thickness,trim,.43);
 `
  );
  dress(
    'Note_Pearl',
    cotton +
      `
   col=vec3(.993,.95,.867)*liningTint+.14*lint-.012*p.x;
   float noteInk=texture2D(plate,p/vec2(3.58,2.18)+.5).a;
   if(axis.z>.5)col=mix(col,vec3(.082,.151,.383),noteInk);
   if(abs(axis.z)<.45)col=trim;
   col*=1.-.38*(1.-smoothstep(-.061,.06,cut))*closeDown;
 `,
    writing
  );
  const coin = `
    col=vec3(.77,.795,.835)*(.64+.41*light+.19*cos(band*13.)+.13*satin);
    col+=vec3(.592,.575,.531)*strip(band-.264,.105)+.29*strip(band+.51,.142)+.036*grain;
 `;
  dress('Seal_Sterling', coin);
  dress('Shell_Clover', coin + 'col=mix(col,vec3(1.,.955,.834),.21);');
  dress(
    'Seal_Enamel',
    `
    float dist=length(p);
    col=vec3(.015,.035,.119)+vec3(.047,.073,.249)*(.53+.37*light+.21*satin);
    col+=vec3(.36,.495,.663)*strip(dist-.228,.021)*(.5-.36*sin(atan(p.y,p.x)+.5));
    col+=vec3(.201,.297,.62)*strip(p.x-.48*p.y-.134+.29*band,.054);
    col*=.69+.31*smoothstep(.071,.21,length(p-vec2(.02,-.026)));
 `
  );
  dress(
    'Seal_Compass',
    `
    float plane=dot(n,normalize(vec3(-.65,.69,.45)));
    col=mix(vec3(.135,.158,.217),vec3(1.03,.99,.936),.19+.85*plane);
    col+=.146*satin+.325*strip(band+.23,.14)+.434*strip(band-.61,.12)+.031*grain;
 `,
    front,
    0.12
  );
  const seal = root.getObjectByName('Seal')!;
  return {
    pose(t: number) {
      seal.visible = t < 0.3;
      materials.forEach((m) => (m.uniforms.time.value = t));
    },
    dispose() {
      materials.forEach((m) => m.dispose());
      for (const tex of [grain, front, back, lining, writing]) tex.dispose();
    },
  };
}
