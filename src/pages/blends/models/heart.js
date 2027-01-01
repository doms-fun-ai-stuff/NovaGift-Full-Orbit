import * as T from 'three'
const TAU=Math.PI*2
const sq=(x,a)=>Math.sign(x)*Math.pow(Math.abs(x),2/a)
export function surface(rows,N=112){
 const pos=[],uv=[],indices=[]
 for(let j=0;j<rows.length;j++){
  const [y,r,depth=r,e=2]=rows[j]
  for(let i=0;i<=N;i++){
   const a=i/N*TAU,k=pos.length/3
   pos.push(sq(Math.sin(a),e)*r,y,sq(Math.cos(a),e)*depth)
   uv.push(i/N,j/(rows.length-1))
   if(j&&i)indices.push(k-N-2,k-N-1,k,k,k-1,k-N-2)
  }
 }
 const g=new T.BufferGeometry()
 g.setAttribute('position',new T.Float32BufferAttribute(pos,3));g.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
 g.setIndex(indices);g.computeVertexNormals()
 const n=g.attributes.normal
 for(let i=0;i<n.count;i+=N+1){
  const a=new T.Vector3().fromBufferAttribute(n,i).add(new T.Vector3().fromBufferAttribute(n,i+N)).normalize()
  n.setXYZ(i,a.x,a.y,a.z);n.setXYZ(i+N,a.x,a.y,a.z)
 }
 return g
}

function texture(w,h,fn){
 const c=document.createElement('canvas');c.width=w;c.height=h;fn(c.getContext('2d'),w,h)
 const map=new T.CanvasTexture(c);map.colorSpace=T.SRGBColorSpace;map.anisotropy=4;return map
}
export function flare(color){
 const map=texture(192,192,c=>{
  const g=c.createRadialGradient(96,96,0,96,96,94)
  g.addColorStop(0,'#fff');g.addColorStop(.06,'#fff9dc');g.addColorStop(.24,'#ffe4bb60');g.addColorStop(1,'#ffdb9300')
  c.fillStyle=g;c.fillRect(0,0,192,192);c.fillStyle='#fff'
  c.beginPath();c.moveTo(96,0)
  for(let j=0;j<4;j++){c.quadraticCurveTo(96,96,192,96);c.translate(96,96);c.rotate(Math.PI/2);c.translate(-96,-96)}c.fill()
 })
 const o=new T.Sprite(new T.SpriteMaterial({map,color,transparent:true,depthWrite:false,toneMapped:false,blending:T.AdditiveBlending}))
 o.renderOrder=18;return o
}
