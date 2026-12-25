// The spaceship's 3D model and the drawings of it in docs/spaceship.md; not part of the game.
// ?view=hero, rear or plan picks the drawing; render.sh saves them all to docs/images.
// Metres, in the axes of Ship in src/ship.ts: the nose at -z, up +y, right +x.
import * as THREE from 'three';
const view=new URLSearchParams(location.search).get('view')||'hero', BP=view==='plan';
const W=innerWidth,H=innerHeight;
const LINE=new THREE.LineBasicMaterial({color:0xbfe0ff});
const mat=(color,o={})=>BP?new THREE.MeshBasicMaterial({color:o.bp??0x123a66,side:2,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1})
 :new THREE.MeshStandardMaterial({color,side:2,flatShading:!o.smooth,metalness:o.m??.35,roughness:o.r??.55,emissive:o.e??0,emissiveIntensity:o.ei??1});
const M={hull:mat(0xb9bec4),dark:mat(0x4a5058,{bp:0x0e2f55}),trim:mat(0xd9691e,{bp:0x1c5088}),tank:mat(0xd8d9d6,{smooth:1}),
 metal:mat(0x6d6a68,{m:.8,r:.4,smooth:1,bp:0x0e2f55}),glass:mat(0x16324a,{m:.9,r:.12,bp:0x2a6ea8,e:0x0a2338}),
 glow:mat(0xffffff,{e:0x7fc4ff,ei:2.5,bp:0x0a2342}),red:new THREE.MeshBasicMaterial({color:0xff2a20,toneMapped:false}),green:new THREE.MeshBasicMaterial({color:0x2aff50,toneMapped:false})};
const ship=new THREE.Group();
function add(g,m,parent=ship,angle=25){const o=new THREE.Mesh(g,m);o.castShadow=o.receiveShadow=true;
 if(BP)o.add(new THREE.LineSegments(new THREE.EdgesGeometry(g,angle),LINE));parent.add(o);return o}
// Octagonal sections {z,w,h,x,y}, chamfer c, lofted along z.
function loft(secs,c=.28){const ring=s=>{const a=s.w/2,b=s.h/2,k=Math.min(s.w,s.h)*c,x=s.x||0,y=s.y||0;
  return [[a,b-k],[a-k,b],[-a+k,b],[-a,b-k],[-a,-b+k],[-a+k,-b],[a-k,-b],[a,-b+k]].map(p=>[p[0]+x,p[1]+y,s.z])};
 const r=secs.map(ring),v=[];const q=(a,b,c,d)=>v.push(...a,...b,...c,...a,...c,...d);
 for(let i=0;i+1<r.length;i++)for(let j=0;j<8;j++){const n=(j+1)%8;q(r[i][j],r[i+1][j],r[i+1][n],r[i][n])}
 for(const e of [r[0],r.at(-1)])for(let j=1;j<7;j++)v.push(...e[0],...e[j],...e[j+1]);
 const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(v,3));g.computeVertexNormals();g.ring=r;return g}
const beam=(a,b,rad,m,parent=ship)=>{a=new THREE.Vector3(...a);b=new THREE.Vector3(...b);const g=new THREE.CylinderGeometry(rad,rad,a.distanceTo(b),8);
 g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,1,0),b.clone().sub(a).normalize()));g.translate(...a.add(b).multiplyScalar(.5));return add(g,m,parent,30)};
// Fuselage
add(loft([{z:-5,w:1.75,h:1.75},{z:-3.9,w:2.1,h:2.1},{z:4.6,w:2.1,h:2.1},{z:5.4,w:1.6,h:1.6}]),M.hull);
add(loft([{z:-4.75,w:1.9,h:1.9},{z:-4.5,w:1.99,h:1.99}]),M.trim);
for(const z of [-3.75,-1.75,4.35])add(loft([{z:z-.08,w:2.17,h:2.17},{z:z+.08,w:2.17,h:2.17}]),M.dark);
for(const x of [-1,1]){add(new THREE.CylinderGeometry(.42,.42,.08,28).rotateZ(Math.PI/2).translate(x*1.07,0,-2.75),M.dark,ship,40);
 add(new THREE.CylinderGeometry(.34,.34,.08,28).rotateZ(Math.PI/2).translate(x*1.1,0,-2.75),M.hull,ship,40);
 add(new THREE.BoxGeometry(.3,.1,1.3).translate(x*.28,1.06,-2.75),M.dark);add(new THREE.BoxGeometry(.3,.1,1.3).translate(x*.28,-1.06,-2.75),M.dark)}
// Cockpit: glass cage in the nose
const cg=loft([{z:-6.5,w:.85,h:.8},{z:-5.8,w:1.45,h:1.4},{z:-5,w:1.7,h:1.7}]);add(cg,M.glass);
if(!BP){for(const r of cg.ring)for(let j=0;j<8;j++)beam(r[j],r[(j+1)%8],.035,M.hull);
 for(let i=0;i<2;i++)for(let j=0;j<8;j++)beam(cg.ring[i][j],cg.ring[i+1][j],.035,M.hull)}
// Main engine
const E=new THREE.Group();E.position.z=2.7;ship.add(E);
add(loft([{z:2.7,w:1.35,h:1.35},{z:3.1,w:1.35,h:1.35}]),M.dark,E);
const prof=[[.42,3.1],[.38,3.3],[.62,3.6],[.88,4],[1.05,4.4],[1.15,4.8]].map(p=>new THREE.Vector2(...p));
add(new THREE.LatheGeometry(prof,40).rotateX(Math.PI/2),M.metal,E,60);
for(const z of [3.75,4.15,4.55]){const r=z<4?.72+(z-3.75)*.64:z<4.4?.945:1.09;add(new THREE.TorusGeometry(r+.02,.035,8,40).translate(0,0,z),M.dark,E,80)}
add(new THREE.CircleGeometry(.6,32).translate(0,0,3.62),M.glow,E,60);
for(let k=0;k<4;k++){const a=k*Math.PI/2+Math.PI/4,c=Math.cos(a),s=Math.sin(a);beam([c*1.05,s*1.05,2.1],[c*.93,s*.93,4.0],.05,M.dark,E)}
// In the plan, round parts get the outlines that edges alone miss
const outline=(pts,parent)=>{if(BP)for(let k=0;k<4;k++){const l=new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts.map(p=>new THREE.Vector3(0,p.x+.015,p.y))),LINE);l.rotation.z=k*Math.PI/2;parent.add(l)}};
outline(prof,E);
// Propellant tanks between the wings, with a camera on each
for(let k=0;k<4;k++){const g=new THREE.Group();g.rotation.z=k*Math.PI/2;ship.add(g);
 add(new THREE.CapsuleGeometry(.48,3.9,12,28).rotateX(Math.PI/2).translate(0,1.3,1.2),M.tank,g,40);
 {const o=new THREE.Group();o.position.y=1.3;g.add(o);const p=[];for(let i=0;i<=12;i++){const a=i*Math.PI/24;p.push(new THREE.Vector2(.48*Math.sin(a),-.75-.48*Math.cos(a)))}for(let i=0;i<=12;i++){const a=i*Math.PI/24;p.push(new THREE.Vector2(.48*Math.cos(a),3.15+.48*Math.sin(a)))}outline(p,o)}
 for(const z of [-.6,1.2,3])add(new THREE.CylinderGeometry(.5,.5,.12,28).rotateX(Math.PI/2).translate(0,1.3,z),M.dark,g,40);
 add(new THREE.BoxGeometry(.26,.16,.3).translate(0,1.83,-.1),M.dark,g);add(new THREE.SphereGeometry(.09,16,8).translate(0,1.93,-.1),M.glass,g,80)}
beam([0,1.0,4.7],[0,1.35,5.7],.05,M.dark);add(new THREE.BoxGeometry(.22,.2,.3).translate(0,1.4,5.75),M.dark);add(new THREE.SphereGeometry(.09,16,8).translate(0,1.4,5.92),M.glass,ship,80);
// Wings: straight, square to the hull and to each other
const R=4.8,C=1.2;
for(let k=0;k<4;k++){const g=new THREE.Group();g.rotation.z=Math.PI/4+k*Math.PI/2;ship.add(g);
 const along=(s,c)=>loft(s,c).rotateY(Math.PI/2).translate(0,0,C);
 add(along([{z:.95,w:2.7,h:.5},{z:1.7,w:2.3,h:.34},{z:R-.3,w:1.6,h:.24}]),M.hull,g);
 add(along([{z:3.45,w:1.88,h:.31},{z:3.85,w:1.8,h:.3}]),M.trim,g);
 add(along([{z:1.9,w:1.3,h:.36},{z:3.25,w:1.1,h:.32}]),M.dark,g);
 if(!BP)for(let i=0;i<8;i++)for(const s of [-1,1])add(new THREE.BoxGeometry(.05,.02,1.05).translate(2+i*.165,s*(.185-i*.0025),C),M.metal,g);
 add(loft([{z:C-1.5,w:.45,h:.45,x:R},{z:C-1.05,w:.8,h:.8,x:R},{z:C+1.05,w:.8,h:.8,x:R},{z:C+1.5,w:.45,h:.45,x:R}]),M.hull,g);
 for(const z of [-.75,.75])add(loft([{z:C+z-.09,w:.84,h:.84,x:R},{z:C+z+.09,w:.84,h:.84,x:R}]),M.dark,g);
 for(const s of [-1,1]){ // fore and aft, then sideways thrusters
  add(new THREE.CylinderGeometry(.12,.23,.36,20,1,true).rotateX(-s*Math.PI/2).translate(R,0,C+s*1.66),M.metal,g,60);
  add(new THREE.CylinderGeometry(.2,.09,.24,20,1,true).rotateX(s>0?0:Math.PI).translate(R,s*.5,C),M.metal,g,60)}
 // Laser, inboard of the pod
 add(new THREE.BoxGeometry(.3,.36,.9).translate(4.15,0,C-.75),M.dark,g);add(new THREE.CylinderGeometry(.07,.07,1,16).rotateX(Math.PI/2).translate(4.15,0,C-1.65),M.metal,g,60);
 const right=k===0||k===3;if(!BP)add(new THREE.SphereGeometry(.09,16,8).translate(R+.44,0,C),right?M.green:M.red,g)}
const box=new THREE.Box3().setFromObject(ship),sz=box.getSize(new THREE.Vector3());document.title=[sz.x,sz.y,sz.z].map(v=>v.toFixed(2)).join(' ')+' z '+box.min.z.toFixed(2)+' '+box.max.z.toFixed(2);

const scene=new THREE.Scene();scene.add(ship);
const ren=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});ren.setSize(W,H);document.body.append(ren.domElement);
if(!BP){ren.shadowMap.enabled=true;ren.toneMapping=THREE.ACESFilmicToneMapping;ren.toneMappingExposure=1.15;
 const rear=view==='rear',sun=new THREE.DirectionalLight(0xfff0dc,4.2);sun.position.set(rear?-9:9,11,rear?7:-10);sun.castShadow=true;sun.shadow.mapSize.set(4096,4096);
 Object.assign(sun.shadow.camera,{left:-7,right:7,top:7,bottom:-7});sun.shadow.bias=-.0006;sun.shadow.normalBias=.02;scene.add(sun);
 const fill=new THREE.DirectionalLight(0x9db8e0,1.0);fill.position.set(rear?9:-9,-5,rear?8:-6);scene.add(fill,new THREE.HemisphereLight(0xc4ccd8,0x4a4c54,1.3));
 const cam=new THREE.PerspectiveCamera(32,W/H,.1,5000);cam.position.set(...(rear?[13,6,16.5]:[-13.5,5.6,-15.5]));cam.lookAt(0,-.1,rear?1.6:.9);
 let seed=7;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647;const p=[],col=[];
 for(let i=0;i<9000;i++){const u=rnd()*2-1,t=rnd()*6.283,q=Math.sqrt(1-u*u);p.push(q*Math.cos(t)*2000,u*2000,q*Math.sin(t)*2000);const b=.15+.85*rnd()**5;col.push(b,b,b*1.1)}
 const sg=new THREE.BufferGeometry();sg.setAttribute('position',new THREE.Float32BufferAttribute(p,3));sg.setAttribute('color',new THREE.Float32BufferAttribute(col,3));
 scene.add(new THREE.Points(sg,new THREE.PointsMaterial({size:1.6,sizeAttenuation:false,vertexColors:true})));
 // plume
 const pg=new THREE.ConeGeometry(1.02,7,48,40,true).rotateX(Math.PI/2).translate(0,0,10.8);
 for(const [k,a] of [[1,.5],[.7,.6],[.4,.9]]){const m=new THREE.ShaderMaterial({transparent:true,depthWrite:false,side:2,blending:THREE.AdditiveBlending,uniforms:{a:{value:a}},
  vertexShader:'varying float t;varying vec3 n,e;void main(){t=(position.z-7.3)/7.;vec4 p=modelViewMatrix*vec4(position,1.);n=normalMatrix*normal;e=-p.xyz;gl_Position=projectionMatrix*p;}',
  fragmentShader:'uniform float a;varying float t;varying vec3 n,e;void main(){float f=abs(dot(normalize(n),normalize(e)));gl_FragColor=vec4(mix(vec3(.75,.9,1.),vec3(.2,.45,1.),t),a*pow(max(0.,1.-t),1.8)*f);}'});
  const o=new THREE.Mesh(pg,m);o.scale.set(k,k,1);scene.add(o)}
 const l=new THREE.PointLight(0x7fc4ff,25,8);l.position.set(0,0,7.3);scene.add(l);
 ren.render(scene,cam);
}else{
 ren.setClearColor(0x0a2342);ren.clear();ren.setScissorTest(true);const S=50,svg=[];
 const V=[['FRONT','seen from ahead',260,330,[0,0,-30],[0,1,0]],['SIDE','left side, nose to the left',890,330,[-30,0,0],[0,1,0]],['TOP','nose to the left',890,900,[0,30,0],[1,0,0]],['REAR','seen from behind',260,900,[0,0,30],[0,1,0]]];
 const P={};
 for(const [n,sub,cx,cy,pos,up] of V){const side=n==='SIDE'||n==='TOP',hw=side?385:235,hh=230,c=new THREE.OrthographicCamera(-hw/S,hw/S,hh/S,-hh/S,.1,60);c.position.set(...pos);c.up.set(...up);const mid=side?.5:0;c.position.z+=mid;c.lookAt(0,0,n==='FRONT'||n==='REAR'?0:mid);
  ren.setViewport(cx-hw,H-cy-hh,2*hw,2*hh);ren.setScissor(cx-hw,H-cy-hh,2*hw,2*hh);ren.render(scene,c);c.updateMatrixWorld();
  P[n]=(x,y,z)=>{const v=new THREE.Vector3(x,y,z).project(c);return [cx+v.x*hw,cy-v.y*hh]};
  svg.push(`<text class=t x=${cx-hw+25} y=${cy-262}>${n}</text><text x=${cx-hw+25+n.length*12+14} y=${cy-262}>${sub}</text>`)}
 const line=(a,b,c='#ffc27a',m='')=>svg.push(`<line x1=${a[0]} y1=${a[1]} x2=${b[0]} y2=${b[1]} stroke="${c}" ${m}/>`);
 const dimH=(x1,x2,y,t)=>{line([x1,y],[x2,y]);for(const x of [x1,x2])line([x,y-7],[x,y+7]);svg.push(`<text class=d x=${(x1+x2)/2} y=${y+21} text-anchor=middle>${t}</text>`)};
 const hx=sz.x/2;dimH(P.FRONT(hx,0,0)[0],P.FRONT(-hx,0,0)[0],580,sz.x.toFixed(1)+' m');
 dimH(P.SIDE(0,0,box.min.z)[0],P.SIDE(0,0,box.max.z)[0],580,sz.z.toFixed(1)+' m');
 const note=(n,p,q,t,an='start')=>{const a=P[n](...p);line(a,q,'#cfe6ff');svg.push(`<circle cx=${a[0]} cy=${a[1]} r=3 fill=#fff /><text x=${q[0]+(an==='start'?5:-5)} y=${q[1]+5} text-anchor=${an}>${t}</text>`)};
 note('SIDE',[-.6,.4,-5.8],[610,215],'1');note('SIDE',[-1,.3,7],[1235,245],'2');note('SIDE',[-1.9,1.9,1.5],[1060,165],'3');note('SIDE',[-3.4,3.4,.4],[800,130],'4','end');note('SIDE',[-1.7,-.1,-1],[770,470],'5','end');note('SIDE',[0,1.4,5.75],[1180,205],'6');note('SIDE',[-1.1,0,-2.75],[680,465],'7','end');
 note('SIDE',[-2.93,2.93,-.8],[745,195],'8','end');note('FRONT',[2.93,2.93,-.9],[150,130],'8');
 note('FRONT',[0,1.95,0],[260,160],'6');note('FRONT',[0,0,-6.5],[260,480],'1');note('FRONT',[-3.39,-3.39,0],[470,440],'4');note('REAR',[.8,0,7.5],[450,900],'2');note('TOP',[0,1.8,-1],[770,1030],'5','end');note('TOP',[1.9,1.9,1.5],[1060,735],'3');
 svg.push('<text x=50 y=1185>1 cockpit · 2 main engine · 3 wing · 4 thruster pod · 5 propellant tank · 6 camera · 7 hatch · 8 laser</text>');
 document.body.insertAdjacentHTML('beforeend',`<svg width=${W} height=${H}>${svg.join('')}</svg>`);
}
