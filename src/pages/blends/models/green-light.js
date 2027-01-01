import * as T from 'three'
import {heelOptics} from './footlight.js'

// The thick collar and base need bright curved reflections even against a dark
// background. Each surface samples the same strip lights with its own normal.
const strips=`
 vec3 V=normalize(vViewPosition),N=normalize(normal);
 vec3 R=reflect(-V,N);
 float grazing=1.-min(1.,abs(dot(V,N)));
 float f=pow(grazing,2.8);
 float u=atan(R.x,R.z),v=R.y;
 float rightWindow=(1.-smoothstep(.25,.395,abs(u-1.82-.07*v)))*smoothstep(-.6,.33,v);
 float leftWindow=(1.-smoothstep(.09,.44,abs(u+1.68+v*.45)))*smoothstep(-.38,.56,v);
 float streak=exp(-pow(abs((u-2.23+v*.063)*31.),2.))*smoothstep(-.8,.5,v);
 float cold=exp(-pow(abs((u+2.33-v*.12)*17.),2.));
 float high=pow(max(dot(R,normalize(vec3(.4,.87,.13))),0.),13.);
 float rim=pow(abs(cos(13.2*v-1.74*R.x+.35*R.z)),22.)*pow(abs(N.y),.66);
 float low=pow(max(dot(R,normalize(vec3(-.59,-.8,.2))),0.),16.);
 vec3 lights=vec3(1.,.86,.73)*(3.7*low+.43*cold+.28*leftWindow+.28*rim)
     +vec3(.9,.85,1.)*(rightWindow*1.38+streak+high*3.8);
 float shine=max(lights.b,lights.r);
`
export function finish(type){
 const isBack=type.endsWith('back'),juice=type.startsWith('juice'),bead=type==='pearl'
 const m=new T.MeshPhysicalMaterial({name:type,color:juice?0x24dc04:bead?0x89fa36:0xfff9ee,
   metalness:0,roughness:.08,transparent:true,depthWrite:false,
   side:isBack?T.BackSide:T.FrontSide,opacity:juice?isBack?.9:.23:bead?.67:.17})
 m.toneMapped=!juice
 m.customProgramCacheKey=()=>type
 m.onBeforeCompile=s=>{
  s.vertexShader='varying vec3 posMM; varying vec3 localEye;\n'+s.vertexShader.replace('#include <begin_vertex>',`
   #include <begin_vertex>
   posMM=position;localEye=vec3(0.,0.,1.)*mat3(modelViewMatrix);`)
  s.fragmentShader='varying vec3 posMM; varying vec3 localEye;\n'+s.fragmentShader.replace('#include <opaque_fragment>',strips+(juice?`
   float top=smoothstep(.50,.89,abs(N.y));
   float wall=length(posMM.xz)/17.56;
   float base=1.-smoothstep(4.9,9.,posMM.y);
   float spill=pow(smoothstep(.15,1.,${isBack?'N.x':'-N.x'}),2.);
   float front=1.-smoothstep(.45,.98,grazing);
   float tint=pow(smoothstep(.38,.88,abs(N.x)),2.);
   float flare=pow(max(0.,dot(N,normalize(vec3(-.75,.1,.68)))),21.);
   float transmission=smoothstep(-.25,.5,localEye.z);
   vec3 core=vec3(.0003,.304,.0007)*(.80+.18*sin(posMM.y*.14));
   vec3 lime=vec3(.085,1.28,.0003)*(.97*spill+.57*base+.11*flare+.064*tint);
   vec3 surfaceLight=vec3(.008,.27,.002)*(.42+top*.35+wall*.24)+lights*.23;
   vec3 inside=core+lime;
   outgoingLight=mix(inside,surfaceLight,top*.48*(1.-base))+vec3(.05,.64,.008)*f+.008*lights;
   outgoingLight*=1.-.86*base*top;
   outgoingLight+=vec3(.26,.98,.018)*exp(-pow(abs(posMM.y-5.78)*2.1,2.));
   outgoingLight+=vec3(.09,.47,.012)*pow(abs(sin(N.x*4.2+N.y)),9.)*tint*.32;
   diffuseColor.a=${isBack?'1.':'clamp(.08+(1.-transmission)*.89+.42*top+.60*f+.55*tint+.64*spill+.47*base,.025,1.)'};
  `:bead?`
   float catchlight=pow(max(dot(N,normalize(vec3(.47,.69,.56))),0.),26.);
   float ceiling=pow(max(dot(N,normalize(vec3(-.36,.8,.48))),0.),87.);
   float sparkle=pow(max(dot(N,normalize(vec3(.75,-.2,.6))),0.),68.);
   float lens=pow(max(0.,-N.y),3.);
   outgoingLight=vec3(.046,.52,.002)*(.26+.52*lens+.1*abs(N.x))+
    vec3(.29,1.,.025)*(f+.33*lens)+lights*.32+
    vec3(1.,.96,1.)*(catchlight*6.+ceiling*4.2+sparkle*5.+.64*pow(grazing,6.));
   diffuseColor.a=clamp(.7+grazing*.45+.45*shine,.2,1.);
  `:`
   float base=1.-smoothstep(3.65,6.,posMM.y);
   float neck=smoothstep(29.,37.,posMM.y);
   float curve=abs(N.y);
   float greenBounce=(1.-smoothstep(0.,.25,abs(sin(5.7*v-1.12*R.x))))*(neck*.34+base)*curve;
   float glint=smoothstep(.4,4.5,max(max(outgoingLight.r,outgoingLight.g),outgoingLight.b));
   float strength=${isBack?'.28':'1.'};
   float depth=max(neck,base);
   float edge=pow(grazing,5.);
   float tall=smoothstep(3.,7.,posMM.y)*(1.-smoothstep(27.,32.,posMM.y));
   float tint=1.-tall*.79;
   float slash=pow(abs(cos(10.*v+3.1*R.x)),18.)*base;
   vec3 light=lights*strength+vec3(.08,.07,.06)*edge+vec3(.018,.69,.001)*greenBounce+.28*glint;
   outgoingLight=(light+vec3(.0021,.0019,.0013))*(1.-base*.88)+lights*slash;
   float mask=(1.-.84*base*curve);
   float keyline=pow(max(0.,cos(13.*v+R.x)),14.)*(base+neck)*abs(N.y);
   outgoingLight+=lights*base*1.1+vec3(1.,.84,.71)*keyline*.69;
   diffuseColor.a=clamp((.003+shine*(.64-.51*tall)+glint*.36*tint+f*.51+edge*.13+curve*(.14+depth*.20)+base*.14+greenBounce*.24)*strength*mask+keyline*.29,.001,.96);
   float keyWindow=exp(-pow(abs(u-1.91)*5.7,4.))*smoothstep(-.54,.34,v)*tall;
   outgoingLight+=keyWindow*vec3(.69,.7,.79);
   diffuseColor.a=min(.974,diffuseColor.a+keyWindow*.39+base*.22*shine);
   // Looking through the foot, softly attenuate the far collar.
   float underside=smoothstep(.08,.74,-localEye.y);
   diffuseColor.a*=1.-.84*underside*neck;
   float heel=underside*base*strength;
   outgoingLight+=vec3(.46,.79,.54)*heel*(.15+.57*curve);
   diffuseColor.a=min(.97,diffuseColor.a+.14*heel);
   vec3 footPoint=posMM;
   vec3 heelColour=vec3(.064,.81,.023)*strength;
   ${heelOptics}
  `)+ '\n#include <opaque_fragment>')
 }
 return m
}
export function stopper(map,end=false){
 const m=new T.MeshStandardMaterial({map,bumpMap:map,bumpScale:end?.16:.33,color:0xffc5b4,roughness:.91,envMapIntensity:.14})
 m.name=end?'End grain':'Toasted cork'
 // Lighting on the round end grain should not follow the screen axes.
 if(end){
  m.color.set(0xffe6cd)
  m.emissiveMap=map
  m.emissive.setRGB(.44,.34,.26)
 }else m.onBeforeCompile=s=>s.fragmentShader=s.fragmentShader.replace('#include <opaque_fragment>',`
    outgoingLight*=.12+1.52*smoothstep(-.14,.85,normal.x+.71*normal.y);
    outgoingLight+=vec3(.014,.004,.001)*pow(1.-max(0.,normal.z),2.);
    #include <opaque_fragment>`)
 return m
}
