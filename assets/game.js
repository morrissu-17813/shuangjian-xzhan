"use strict";
function bootGame(){
/* ===== Anti-zoom / anti-scroll guards =====
   Rapid taps on buttons must never double-tap-zoom the page (iOS Safari
   ignores user-scalable=no, so block the gestures themselves), and a
   long-press must not select text or pop the callout menu mid-fight.
   Text inputs keep native behaviour; the menu panel keeps pan-y scroll. */
(function(){
  function isInput(t){return t&&(t.tagName==="INPUT"||t.tagName==="TEXTAREA");}
  function pd(e){e.preventDefault();}
  ["gesturestart","gesturechange","gestureend"].forEach(function(ev){
    document.addEventListener(ev,pd,{passive:false});
  });
  document.addEventListener("dblclick",function(e){if(!isInput(e.target))e.preventDefault();});
  document.addEventListener("contextmenu",function(e){if(!isInput(e.target))e.preventDefault();});
  var lastTouchEnd=0;
  document.addEventListener("touchend",function(e){
    var now=Date.now();
    if(now-lastTouchEnd<350&&!isInput(e.target))e.preventDefault(); /* double-tap zoom */
    lastTouchEnd=now;
  },{passive:false});
  document.addEventListener("touchmove",function(e){
    var t=e.target;
    if(isInput(t))return;
    if(t&&t.closest&&t.closest(".panel"))return; /* menu panel scrolls */
    e.preventDefault();
  },{passive:false});
})();
function isSecurityErr(err){
  var m=String((err&&err.message)||err||"");
  return (err&&err.name==="SecurityError")||/SecurityError|operation is insecure/i.test(m);
}
/* Small auto-dismissing error toast (see #errBox CSS: top-center,
   pointer-events:none). The same message repeating every frame is
   shown once, not kept alive forever. */
var errHideTimer=null,errShownMsg="",errShownAt=0;
function showErr(msg){
  var b=document.getElementById("errBox");if(!b)return;
  var now=Date.now();
  if(msg===errShownMsg&&now-errShownAt<30000)return;
  errShownMsg=msg;errShownAt=now;
  b.textContent=msg;b.style.display="block";
  if(errHideTimer)clearTimeout(errHideTimer);
  errHideTimer=setTimeout(function(){b.style.display="none";},6000);
}
window.addEventListener("error",function(e){
  /* Sandboxed public-share iframes throw SecurityError for storage /
     EventSource / RTC access. That is an environment restriction, not a
     game crash: never show the red box for it, and if a room-code join
     is in flight, hand over to the automatic fallback flow instead. */
  if(isSecurityErr(e.error||e.message)){
    try{
      if(typeof net!=="undefined"&&net&&net.joinState&&!net.joinState.done&&
         net.joinState.stage==="sig"&&typeof sigJoinFailed==="function")
        sigJoinFailed(net.joinState.token);
    }catch(err){}
    if(window.console)console.warn("ignored SecurityError (sandboxed environment)",e.message);
    return;
  }
  showErr("發生錯誤："+(e.message||e.type));
});
window.addEventListener("unhandledrejection",function(e){
  if(isSecurityErr(e.reason)){e.preventDefault();return;}
});
var clamp=function(v,a,b){return v<a?a:(v>b?b:v);};
var lerp=function(a,b,t){return a+(b-a)*t;};
var smooth=function(t){return t*t*(3-2*t);};
var rand=function(a,b){return a+Math.random()*(b-a);};
var reducedMotion=window.matchMedia&&window.matchMedia("(prefers-reduced-motion: reduce)").matches;
var isCoarse=window.matchMedia&&window.matchMedia("(pointer: coarse)").matches;
var QUALITY=(isCoarse||Math.min(screen.width,screen.height)<520)?"mobile":"desktop";
if(isCoarse||window.innerWidth<860)document.body.classList.add("touchUI");
/* Best-effort true fullscreen on touch devices (Android Chrome; iPhone
   Safari has no element fullscreen and Muse's iframe may refuse —
   both fail silently, the 100dvh layout already fills the screen). */
function tryFullscreen(){
  if(!isCoarse)return;
  try{
    var el=document.documentElement;
    if(document.fullscreenEnabled&&el.requestFullscreen&&!document.fullscreenElement){
      var pr=el.requestFullscreen();
      var lock=function(){try{
        if(screen.orientation&&screen.orientation.lock){
          var q=screen.orientation.lock("landscape");
          if(q&&q.catch)q.catch(function(){});
        }}catch(e){}};
      if(pr&&pr.then)pr.then(lock,function(){});else lock();
    }
  }catch(e){}
}

/* ================= Renderer / scene ================= */
var renderer=new THREE.WebGLRenderer({antialias:QUALITY==="desktop",powerPreference:"high-performance"});
var SOFTWARE_GL=false;
try{var dbg=renderer.getContext().getExtension("WEBGL_debug_renderer_info");
  var rname=dbg?String(renderer.getContext().getParameter(dbg.UNMASKED_RENDERER_WEBGL)):"";
  SOFTWARE_GL=/swiftshader|llvmpipe|software/i.test(rname);}catch(e){}
renderer.setPixelRatio(SOFTWARE_GL?0.65:Math.min(window.devicePixelRatio||1,QUALITY==="desktop"?1.75:1.3));
renderer.shadowMap.enabled=!SOFTWARE_GL;
renderer.shadowMap.type=THREE.PCFShadowMap;
renderer.toneMapping=THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure=1.38;
renderer.outputColorSpace=THREE.SRGBColorSpace;
document.getElementById("gl").appendChild(renderer.domElement);
var scene=new THREE.Scene();
scene.fog=new THREE.FogExp2(0x241a2e,0.013);
var camera=new THREE.PerspectiveCamera(42,1,0.1,120);
camera.position.set(0,2.3,10.5);
var pmrem=new THREE.PMREMGenerator(renderer);
scene.environment=pmrem.fromScene(new THREE.RoomEnvironment(),0.04).texture;

/* Radiance HDR (RGBE) parser — Poly Haven HDRI, no extra loader needed */
function parseHDR(buf){
  var bytes=new Uint8Array(buf),pos=0;
  function readLine(){var line="";while(pos<bytes.length){var c=bytes[pos++];if(c===10)break;line+=String.fromCharCode(c);}return line;}
  var magic=readLine();
  if(magic.indexOf("#?")!==0)throw new Error("HDR 格式不符");
  while(true){var l=readLine();if(l==="")break;}
  var res=readLine().split(/\s+/);
  var h=parseInt(res[1],10),w=parseInt(res[3],10);
  var data=new Float32Array(w*h*4);
  var scan=new Uint8Array(w*4);
  for(var y=0;y<h;y++){
    if(bytes[pos]===2&&bytes[pos+1]===2&&!(bytes[pos+2]&0x80)){
      var width=(bytes[pos+2]<<8)|bytes[pos+3];pos+=4;
      for(var ch=0;ch<4;ch++){
        var x=0;
        while(x<width){
          var count=bytes[pos++];
          if(count>128){var val=bytes[pos++];for(var i=0;i<count-128;i++)scan[x++*4+ch]=val;}
          else{for(var j=0;j<count;j++)scan[x++*4+ch]=bytes[pos++];}
        }
      }
    }else{
      for(var k=0;k<w*4;k++)scan[k]=bytes[pos++];
    }
    for(var px=0;px<w;px++){
      var r=scan[px*4],g=scan[px*4+1],b=scan[px*4+2],e=scan[px*4+3];
      var idx=(y*w+px)*4;
      if(e===0){data[idx]=data[idx+1]=data[idx+2]=0;}
      else{var f=Math.pow(2,e-136);data[idx]=(r+0.5)*f;data[idx+1]=(g+0.5)*f;data[idx+2]=(b+0.5)*f;}
      data[idx+3]=1;
    }
  }
  var tex=new THREE.DataTexture(data,w,h,THREE.RGBAFormat,THREE.FloatType);
  tex.mapping=THREE.EquirectangularReflectionMapping;
  tex.colorSpace=THREE.LinearSRGBColorSpace;
  tex.needsUpdate=true;
  return tex;
}
(window.AssetCache?AssetCache.buffer("assets/sky_dusk_1k.hdr"):fetch("assets/sky_dusk_1k.hdr").then(function(r){return r.arrayBuffer();})).then(function(buf){
  var tex=parseHDR(buf);
  scene.background=tex;
  if("backgroundIntensity" in scene)scene.backgroundIntensity=0.74;
  scene.environment=pmrem.fromEquirectangular(tex).texture;
}).catch(function(){});

/* ================= PBR textures (Poly Haven CC0) ================= */
var texCache={},texClones={};
function pbrSet(id,rx,ry){
  function load(kind,srgb){
    var key=id+"_"+kind,path="assets/"+key+".jpg";
    if(!texCache[key]){
      /* placeholder texture filled from the asset cache (blob URL on a
         cache hit) so repeat visits never re-download scene textures;
         clones registered below get the image the moment it lands */
      var base=new THREE.Texture();
      base.wrapS=base.wrapT=THREE.RepeatWrapping;
      base.anisotropy=QUALITY==="desktop"?4:2;
      if(srgb)base.colorSpace=THREE.SRGBColorSpace;
      texCache[key]=base;texClones[key]=[];
      var apply=function(u){
        var img=new Image();
        img.onload=function(){
          base.image=img;base.needsUpdate=true;
          texClones[key].forEach(function(t){t.image=img;t.needsUpdate=true;});
        };
        img.onerror=function(){if(u!==path)apply(path);};
        img.src=u;
      };
      if(window.AssetCache)AssetCache.url(path).then(apply);
      else apply(path);
    }
    var t=texCache[key].clone();
    if(texCache[key].image)t.image=texCache[key].image;
    t.wrapS=t.wrapT=THREE.RepeatWrapping;t.repeat.set(rx,ry);
    t.needsUpdate=true;
    texClones[key].push(t);
    return t;
  }
  return {map:load("diff",true),normalMap:load("nor_gl",false),roughnessMap:load("rough",false)};
}
var cobble=pbrSet("cobblestone_floor_04",13,9);
var stone=pbrSet("stone_brick_wall_001",2.6,1.1);
var stoneSide=pbrSet("stone_brick_wall_001",2.2,1);
var wood=pbrSet("wood_planks_grey",5,3);
function stdMat(set,rough,extra){
  var m=new THREE.MeshStandardMaterial({map:set.map,normalMap:set.normalMap,roughnessMap:set.roughnessMap,
    roughness:rough,metalness:0.0,envMapIntensity:0.95});
  if(extra)for(var k in extra){if(k==="color")m.color.setHex(extra[k]);else m[k]=extra[k];}
  return m;
}

/* ================= Lights ================= */
var sun=new THREE.DirectionalLight(0xffa860,4.0);
sun.position.set(-10,4.8,3.2);
sun.castShadow=true;
sun.shadow.mapSize.set((QUALITY==="desktop"&&!SOFTWARE_GL)?2048:1024,(QUALITY==="desktop"&&!SOFTWARE_GL)?2048:1024);
sun.shadow.camera.left=-13;sun.shadow.camera.right=13;
sun.shadow.camera.top=10;sun.shadow.camera.bottom=-4;
sun.shadow.camera.near=1;sun.shadow.camera.far=34;
sun.shadow.bias=-0.0006;sun.shadow.normalBias=0.02;
scene.add(sun);
scene.add(new THREE.HemisphereLight(0x7e93bd,0x33241c,0.52));
var rim=new THREE.DirectionalLight(0x86c5ff,1.7);rim.position.set(8,5.5,-8);scene.add(rim);
var lanternLights=[];

/* ================= Arena ================= */
function box(w,h,d,mat,x,y,z,parent){
  var m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mat);
  m.position.set(x,y,z);m.castShadow=true;m.receiveShadow=true;
  (parent||scene).add(m);return m;
}
var ground=new THREE.Mesh(new THREE.PlaneGeometry(46,30),stdMat(cobble,0.58));
ground.rotation.x=-Math.PI/2;ground.receiveShadow=true;scene.add(ground);
var platform=box(16.4,0.22,5.6,stdMat(wood,0.42),0,0.11,0);
platform.castShadow=false;
var platEdgeMat=new THREE.MeshStandardMaterial({color:0x4a3524,roughness:0.85});
box(16.4,0.1,0.18,platEdgeMat,0,0.24,2.8);box(16.4,0.1,0.18,platEdgeMat,0,0.24,-2.8);
var wallMat=stdMat(stone,0.95);
box(15,5.4,0.7,wallMat,-8.6,2.7,-6.2);
box(15,5.4,0.7,wallMat,8.6,2.7,-6.2);
box(4.4,1.7,0.7,wallMat,0,4.55,-6.2);
box(0.5,3.8,0.9,wallMat,-1.95,1.9,-6.2);
box(0.5,3.8,0.9,wallMat,1.95,1.9,-6.2);
var doorMat=stdMat(pbrSet("wood_planks_grey",1.4,1.6),0.88,{color:0x9a7a5c});
var doorL=box(1.68,3.7,0.14,doorMat,-0.86,1.85,-6.45);
var doorR=box(1.68,3.7,0.14,doorMat,0.86,1.85,-6.45);
var studMat=new THREE.MeshStandardMaterial({color:0x2c2620,roughness:0.5,metalness:0.8});
for(var dxi=-1;dxi<=1;dxi+=2)for(var dyi=0;dyi<4;dyi++)for(var dzi=0;dzi<3;dzi++){
  var stud=new THREE.Mesh(new THREE.SphereGeometry(0.045,8,6),studMat);
  stud.position.set(dxi*0.86+ (dzi-1)*0.5,0.55+dyi*0.85,-6.36);scene.add(stud);
}
var capMat=new THREE.MeshStandardMaterial({color:0x35313c,roughness:0.9});
box(31.5,0.34,1.15,capMat,0,5.57,-6.2);
var sideMat=stdMat(stoneSide,0.95);
box(0.7,4.4,13,sideMat,-11.5,2.2,-1);box(0.7,4.4,13,sideMat,11.5,2.2,-1);
box(1.1,0.3,13,capMat,-11.5,4.55,-1);box(1.1,0.3,13,capMat,11.5,4.55,-1);
var roofMat=new THREE.MeshStandardMaterial({color:0x2c2733,roughness:1});
var houseMat=new THREE.MeshStandardMaterial({color:0x3d3542,roughness:1});
function rooftop(x,z,w,h){
  var g=new THREE.Group();g.position.set(x,0,z);
  var body=new THREE.Mesh(new THREE.BoxGeometry(w,h,w*0.8),houseMat);body.position.y=h/2;g.add(body);
  var roof=new THREE.Mesh(new THREE.ConeGeometry(w*0.78,h*0.42,4),roofMat);
  roof.position.y=h+h*0.21;roof.rotation.y=Math.PI/4;roof.scale.z=0.72;g.add(roof);
  scene.add(g);
}
rooftop(-13,-13,6,4.6);rooftop(-5.5,-15,7,5.6);rooftop(3,-14,6,4.2);
rooftop(10.5,-13.5,7,5.2);rooftop(16,-12,5,3.8);rooftop(-18,-11,5,3.6);
var pillarMat=stdMat(pbrSet("wood_planks_grey",1,3),0.85);
function bannerTexture(ch,bg,fg){
  var c=document.createElement("canvas");c.width=128;c.height=384;
  var g=c.getContext("2d");g.fillStyle=bg;g.fillRect(0,0,128,384);
  g.strokeStyle=fg;g.lineWidth=5;g.strokeRect(9,9,110,366);
  g.fillStyle=fg;g.font="900 84px 'Songti TC','PMingLiU',serif";g.textAlign="center";g.textBaseline="middle";
  g.fillText(ch,64,192);
  var t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;t.anisotropy=4;return t;
}
var banners=[];
function pillar(x,ch,bg){
  var p=new THREE.Mesh(new THREE.CylinderGeometry(0.17,0.2,5.6,12),pillarMat);
  p.position.set(x,2.8,-4.4);p.castShadow=true;p.receiveShadow=true;scene.add(p);
  box(1.15,0.14,0.14,platEdgeMat,x,5.35,-4.4);
  var cloth=new THREE.Mesh(new THREE.PlaneGeometry(0.92,2.7,1,8),
    new THREE.MeshStandardMaterial({map:bannerTexture(ch,bg,"#e8c476"),roughness:0.92,side:THREE.DoubleSide}));
  cloth.position.set(x,3.95,-4.38);cloth.castShadow=true;scene.add(cloth);
  banners.push(cloth);
}
pillar(-5.6,"劍","#123f42");pillar(5.6,"俠","#5e1a1e");
function lantern(x,z,withLight){
  var g=new THREE.Group();g.position.set(x,0,z);
  var sm=new THREE.MeshStandardMaterial({color:0x6b6670,roughness:0.95});
  var base=new THREE.Mesh(new THREE.CylinderGeometry(0.34,0.42,0.3,8),sm);base.position.y=0.15;g.add(base);
  var post=new THREE.Mesh(new THREE.CylinderGeometry(0.13,0.16,1.05,8),sm);post.position.y=0.8;g.add(post);
  var glowMat=new THREE.MeshStandardMaterial({color:0xffc98a,emissive:0xff9a3c,emissiveIntensity:2.6,roughness:0.6});
  var lamp=new THREE.Mesh(new THREE.BoxGeometry(0.46,0.42,0.46),glowMat);lamp.position.y=1.55;g.add(lamp);
  var cap=new THREE.Mesh(new THREE.ConeGeometry(0.52,0.34,4),sm);cap.position.y=1.93;cap.rotation.y=Math.PI/4;g.add(cap);
  g.traverse(function(o){if(o.isMesh){o.castShadow=true;o.receiveShadow=true;}});
  scene.add(g);
  if(withLight){var pl=new THREE.PointLight(0xff9a4a,11,9.5,1.8);pl.position.set(x,1.6,z+0.3);scene.add(pl);
  lanternLights.push({light:pl,base:11,seed:Math.random()*10});}
}
lantern(-7.6,-3.1,true);lantern(7.6,-3.1,true);lantern(-7.6,3.4,false);lantern(7.6,3.4,false);
var moteCount=QUALITY==="desktop"?260:120;
var moteGeo=new THREE.BufferGeometry();
var motePos=new Float32Array(moteCount*3);
for(var mi=0;mi<moteCount;mi++){
  motePos[mi*3]=rand(-11,11);motePos[mi*3+1]=rand(0.2,5.5);motePos[mi*3+2]=rand(-5,4);
}
moteGeo.setAttribute("position",new THREE.BufferAttribute(motePos,3));
function softSprite(){
  var c=document.createElement("canvas");c.width=c.height=64;
  var g=c.getContext("2d");var gr=g.createRadialGradient(32,32,0,32,32,32);
  gr.addColorStop(0,"rgba(255,255,255,1)");gr.addColorStop(0.4,"rgba(255,255,255,.55)");gr.addColorStop(1,"rgba(255,255,255,0)");
  g.fillStyle=gr;g.fillRect(0,0,64,64);
  return new THREE.CanvasTexture(c);
}
var spriteTex=softSprite();
var motes=new THREE.Points(moteGeo,new THREE.PointsMaterial({size:0.055,map:spriteTex,transparent:true,
  opacity:0.5,color:0xffd9b0,depthWrite:false,blending:THREE.AdditiveBlending}));
motes.visible=!SOFTWARE_GL;scene.add(motes);

/* ================= Characters: real skinned GLB models =================
   青衫客 = AI-generated model (Hunyuan3D-2.1) in teal robe,
   programmatically rigged onto a
   Mixamo-compatible skeleton (mixamorig:*, Character armature 0.01 scale,
   same as Michelle) so the existing clips drive it directly.
   緋衣客 = Soldier/Vanguard (Mixamo character distributed with the
   three.js examples), clothing recolored crimson; AI model pending.
   Animations: Quaternius Universal Animation Library 1+2 (CC0 1.0)
   sword/idle/walk/hit/roll/death clips, retargeted offline onto the
   Mixamo rig and baked into the GLB files.
   Runtime blends clips with AnimationMixer crossfades (anticipation and
   follow-through come from the mocap clips themselves). */
var CLIP_DUR={idle:1.67,walk:0.93,walkSlow:1.33,walkBack:1.33,light1:0.43,light2:0.53,
  light3:1.15,heavy:1.30,jumpAtk:0.95,ult:1.49,block:0.50,parry:0.50,hit:0.33,
  hitHeavy:0.43,down:0.83,ko:2.40,getup:1.53,dodge:1.08,jump:1.00,land:0.55,win:1.00};
var modelsReady=0,modelsFailed=false;
function gripTexture(colorCss){
  var c=document.createElement("canvas");c.width=c.height=64;
  var g=c.getContext("2d");g.fillStyle="#241a12";g.fillRect(0,0,64,64);
  g.strokeStyle=colorCss;g.lineWidth=5;
  for(var i=-64;i<128;i+=14){g.beginPath();g.moveTo(i,64);g.lineTo(i+32,0);g.stroke();}
  var t=new THREE.CanvasTexture(c);t.wrapS=t.wrapT=THREE.RepeatWrapping;t.repeat.set(2,3);
  t.colorSpace=THREE.SRGBColorSpace;return t;
}
function buildSword(cfg){
  var group=new THREE.Group();
  var steel=new THREE.MeshPhysicalMaterial({color:0xf4f9ff,roughness:0.12,metalness:1.0,
    envMapIntensity:2.1,emissive:new THREE.Color(cfg.trail),emissiveIntensity:0.24});
  var gold=new THREE.MeshStandardMaterial({color:0xc9a24d,roughness:0.32,metalness:0.9,envMapIntensity:1.3});
  var shape=new THREE.Shape();
  shape.moveTo(-0.036,0);shape.lineTo(0.036,0);shape.lineTo(0.018,0.86);
  shape.lineTo(0,0.99);shape.lineTo(-0.018,0.86);shape.closePath();
  var blade=new THREE.Mesh(new THREE.ExtrudeGeometry(shape,
    {depth:0.007,bevelEnabled:true,bevelThickness:0.0035,bevelSize:0.0035,bevelSegments:2}),steel);
  blade.position.set(0,0.135,-0.0035);blade.castShadow=true;group.add(blade);
  var fuller=new THREE.Mesh(new THREE.BoxGeometry(0.008,0.76,0.015),
    new THREE.MeshStandardMaterial({color:0x8fa8bc,roughness:0.28,metalness:1,envMapIntensity:1.2}));
  fuller.position.set(0,0.53,0);group.add(fuller);
  var edgeGlow=new THREE.Mesh(new THREE.BoxGeometry(0.007,0.84,0.007),
    new THREE.MeshBasicMaterial({color:cfg.trail,transparent:true,opacity:1}));
  edgeGlow.position.set(0.031,0.55,0);group.add(edgeGlow);
  var edgeGlow2=edgeGlow.clone();edgeGlow2.position.x=-0.031;group.add(edgeGlow2);
  var guard=new THREE.Mesh(new THREE.CylinderGeometry(0.07,0.07,0.022,20),gold);
  guard.position.y=0.125;guard.castShadow=true;group.add(guard);
  var guardRing=new THREE.Mesh(new THREE.TorusGeometry(0.07,0.013,8,24),gold);
  guardRing.position.y=0.125;guardRing.rotation.x=Math.PI/2;group.add(guardRing);
  var grip=new THREE.Mesh(new THREE.CylinderGeometry(0.02,0.022,0.17,12),
    new THREE.MeshStandardMaterial({map:gripTexture(cfg.trimCss),roughness:0.85}));
  grip.position.y=0.035;grip.castShadow=true;group.add(grip);
  var pommel=new THREE.Mesh(new THREE.SphereGeometry(0.03,14,10),gold);
  pommel.position.y=-0.065;group.add(pommel);
  var tasselPivot=new THREE.Group();tasselPivot.position.y=-0.075;group.add(tasselPivot);
  var tassel=new THREE.Mesh(new THREE.ConeGeometry(0.027,0.17,10),
    new THREE.MeshStandardMaterial({color:cfg.tassel,roughness:0.9}));
  tassel.position.y=-0.085;tassel.rotation.x=Math.PI;tasselPivot.add(tassel);
  var tip=new THREE.Object3D();tip.position.y=1.13;group.add(tip);
  var bladeBase=new THREE.Object3D();bladeBase.position.y=0.15;group.add(bladeBase);
  return {group:group,tip:tip,bladeBase:bladeBase,tassel:tasselPivot};
}
function playClip(f,name,opts){
  if(!f.mixer||!f.actions[name])return;
  opts=opts||{};
  var a=f.actions[name],fade=(opts.fade==null?0.12:opts.fade);
  if(f.currentAction===a&&!opts.restart){
    if(opts.timeScale)a.timeScale=opts.timeScale;
    return;
  }
  a.reset();a.enabled=true;
  a.setLoop(opts.loop?THREE.LoopRepeat:THREE.LoopOnce,opts.loop?Infinity:1);
  a.clampWhenFinished=!opts.loop;
  a.timeScale=opts.timeScale||1;
  if(opts.startTime)a.time=Math.min(opts.startTime,Math.max(0,a.getClip().duration-0.002));
  a.fadeIn(fade);a.play();
  if(f.currentAction&&f.currentAction!==a)f.currentAction.fadeOut(fade);
  f.currentAction=a;f.currentClip=name;
}
function desiredClip(f){
  var dur=function(n){return f.clipDur[n]||CLIP_DUR[n]||1;};
  switch(f.state){
    case "attack": case "ult": {
      var a=f.action;
      var clip=(a&&a.clip)||f.actionName;
      return {name:clip,loop:false,fade:0.07,ts:a?dur(clip)/a.dur:1};
    }
    case "block": return {name:"block",loop:true,fade:0.13,ts:0.85};
    case "parryPose": return {name:"parry",loop:false,fade:0.06,ts:dur("parry")/0.38};
    case "stagger": return {name:"hitHeavy",loop:false,fade:0.08,ts:dur("hitHeavy")/0.85};
    case "hitstun": {
      var heavy=(f.stunDur||0.3)>=0.4;
      var nm=heavy?"hitHeavy":"hit";
      return {name:nm,loop:false,fade:0.05,ts:dur(nm)/Math.max(0.18,f.stunDur||0.3)};
    }
    case "dodge":
      /* forward = ground roll clip; backward = procedural backflip
         (root rotation in updateFighterVisual) over an airborne pose */
      if(f.rollBack)return {name:"jump",loop:false,fade:0.06,ts:dur("jump")/0.55};
      return {name:"dodge",loop:false,fade:0.07,ts:dur("dodge")/0.55};
    case "jump": return {name:"jump",loop:true,fade:0.16,ts:1};
    case "down": return {name:"down",loop:false,fade:0.06,ts:dur("down")/0.9};
    case "ko": return {name:"ko",loop:false,fade:0.08,ts:dur("ko")/2.5};
    case "getup": return {name:"getup",loop:false,fade:0.1,ts:dur("getup")/0.8};
    case "win": return {name:"win",loop:true,fade:0.25,ts:1};
    case "walk": {
      var back=f.moving*f.facing<0;
      var spd=(f.cfg.speed||3.55)/3.55;
      return {name:back?"walkBack":"walk",loop:true,fade:0.16,ts:(back?1.25:1.12)*spd};
    }
    default:
      if(f.landT>0)return {name:"land",loop:false,fade:0.06,ts:dur("land")/0.32};
      return {name:"idle",loop:true,fade:0.18,ts:1};
  }
}
function loadFighterModel(f){
  var loader=new THREE.GLTFLoader();
  /* models are meshopt-compressed (EXT_meshopt_compression) + 1K WebP textures */
  if(window.MeshoptDecoder&&loader.setMeshoptDecoder)loader.setMeshoptDecoder(window.MeshoptDecoder);
  var triedDirect=false;
  function attemptLoad(u){
    loader.load(u,onModel,function(ev){
      if(ev&&ev.total>0&&modelsReady<2){
        var n=document.getElementById("loadNote");
        if(n)n.textContent="角色載入中… "+modelsReady+"/2（"+f.name+" "+Math.round(ev.loaded/ev.total*100)+"%）";
      }
    },function(err){
      if(!triedDirect&&u!==f.cfg.model){triedDirect=true;attemptLoad(f.cfg.model);return;}
      modelsFailed=true;
      var note=document.getElementById("loadNote");
      if(note)note.textContent="角色模型載入失敗，請點「重新載入素材」或重新整理頁面再試。";
      showErr("角色模型載入失敗："+f.cfg.model);
      if(window.console)console.error(err);
    });
  }
  if(window.AssetCache)AssetCache.url(f.cfg.model).then(attemptLoad);
  else attemptLoad(f.cfg.model);
  function onModel(gltf){
    var model=gltf.scene;
    model.scale.setScalar(f.cfg.modelScale);
    if(f.cfg.modelY)model.position.y=f.cfg.modelY;
    f.mats=[];
    model.traverse(function(o){
      if(o.isMesh){
        o.castShadow=true;o.frustumCulled=false;
        var mats=Array.isArray(o.material)?o.material:[o.material];
        mats.forEach(function(m){
          if(m&&f.mats.indexOf(m)<0){
            if("envMapIntensity" in m)m.envMapIntensity=0.55;
            if(m.emissive){
              m.userData.baseEmissive=m.emissive.getHex();
              m.userData.baseEmissiveI=m.emissiveIntensity;
            }
            m.userData.baseOpacity=(m.opacity==null?1:m.opacity);
            m.userData.baseTransparent=!!m.transparent;
            f.mats.push(m);
          }
        });
      }
    });
    f.modelRoot.add(model);
    f.modelScene=model;
    var hand=null;
    model.traverse(function(o){if(o.name&&/RightHand$/.test(o.name))hand=o;});
    if(hand){
      /* Always attach the bright built sword: 青衫客's baked-in blade is a
         short thin grey sliver that vanishes against the dark arena, so a
         full-size metal sword (bright blade + gold guard + grip + tassel)
         is mounted on RightHand, aligned with the baked-in blade's measured
         direction (cfg.swordDir, hand-local centimetre space) so it covers
         the sliver and the trail anchors follow the new blade. */
      var sword=buildSword(f.cfg);
      sword.group.scale.setScalar(100); /* hand bone space is centimetres */
      if(f.cfg.swordDir){
        var dir=new THREE.Vector3(f.cfg.swordDir[0],f.cfg.swordDir[1],f.cfg.swordDir[2]).normalize();
        sword.group.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),dir);
        sword.group.position.set(f.cfg.swordPos[0],f.cfg.swordPos[1],f.cfg.swordPos[2]);
      }else{
        sword.group.position.set(0,6.5,0);
        sword.group.rotation.set(f.cfg.swordRot[0],f.cfg.swordRot[1],f.cfg.swordRot[2]);
      }
      hand.add(sword.group);
      f.sword=sword;
    }
    /* dodge afterimage ghosts: clones of the skinned mesh(es) sharing the
       live skeleton, offset back to where the roll passed through */
    f.ghostPool=[];f.ghostCursor=0;
    var skinned=[];
    model.traverse(function(o){if(o.isSkinnedMesh)skinned.push(o);});
    for(var gi=0;gi<6;gi++){
      var gmat=new THREE.MeshBasicMaterial({color:f.cfg.trail,transparent:true,opacity:0,
        depthWrite:false,blending:THREE.AdditiveBlending,side:THREE.DoubleSide});
      var gmeshes=skinned.map(function(m){
        var c=m.clone();c.material=gmat;c.castShadow=false;c.receiveShadow=false;
        c.frustumCulled=false;c.visible=false;c.renderOrder=3;scene.add(c);return c;
      });
      f.ghostPool.push({meshes:gmeshes,mat:gmat,t:0,dur:0.52,active:false,sx:0,sy:0});
    }
    f.mixer=new THREE.AnimationMixer(model);
    f.actions={};f.clipDur={};
    gltf.animations.forEach(function(clip){
      f.actions[clip.name]=f.mixer.clipAction(clip);
      f.clipDur[clip.name]=clip.duration;
    });
    f.clipKey="";
    playClip(f,"idle",{fade:0.05,loop:true,restart:true});
    modelsReady++;
    var note=document.getElementById("loadNote");
    if(modelsReady>=2){
      if(note)note.style.display="none";
      ["btnAI","btnNet"].forEach(function(id){
        var el=document.getElementById(id);if(el)el.disabled=false;
      });
    }else if(note){
      note.textContent="角色載入中… "+modelsReady+"/2";
    }
  }
}


/* ================= Effects: sword trail, sparks, rings ================= */
function makeTrail(color){
  var N=QUALITY==="desktop"?48:38;
  var geo=new THREE.BufferGeometry();
  var pos=new Float32Array(N*2*3),col=new Float32Array(N*2*4),idx=[];
  for(var i=0;i<N-1;i++){var a=i*2;idx.push(a,a+1,a+2,a+1,a+3,a+2);}
  geo.setAttribute("position",new THREE.BufferAttribute(pos,3));
  geo.setAttribute("color",new THREE.BufferAttribute(col,4));
  geo.setIndex(idx);
  var mat=new THREE.MeshBasicMaterial({vertexColors:true,transparent:true,side:THREE.DoubleSide,
    depthWrite:false,blending:THREE.AdditiveBlending});
  var mesh=new THREE.Mesh(geo,mat);mesh.frustumCulled=false;mesh.renderOrder=5;scene.add(mesh);
  var c=new THREE.Color(color);
  return {mesh:mesh,N:N,hist:[],color:c,
    push:function(tip,base,alpha){
      this.hist.unshift({tx:tip.x,ty:tip.y,tz:tip.z,bx:base.x,by:base.y,bz:base.z,a:alpha});
      if(this.hist.length>this.N)this.hist.pop();
      var p=geo.attributes.position.array,cc=geo.attributes.color.array;
      for(var i=0;i<this.N;i++){
        var h=this.hist[Math.min(i,this.hist.length-1)]||{tx:0,ty:-9,tz:0,bx:0,by:-9,bz:0,a:0};
        var u=i/(this.N-1);
        var fade=h.a*Math.pow(1-u,1.25);
        /* ribbon narrows toward the tail: base edge pulled toward tip */
        var narrow=u*0.38;
        var bx=h.bx+(h.tx-h.bx)*(narrow-0.14),by=h.by+(h.ty-h.by)*(narrow-0.14),bz=h.bz+(h.tz-h.bz)*(narrow-0.14);
        var ex=h.tx+(h.tx-h.bx)*0.24,ey=h.ty+(h.ty-h.by)*0.24,ez=h.tz+(h.tz-h.bz)*0.24;
        p[i*6]=ex;p[i*6+1]=ey;p[i*6+2]=ez;
        p[i*6+3]=bx;p[i*6+4]=by;p[i*6+5]=bz;
        /* white-hot core at tip edge, colour wash at base edge */
        var core=1-u*0.75;
        cc[i*8]=lerp(this.color.r,1,core*0.85)*1.55;cc[i*8+1]=lerp(this.color.g,1,core*0.85)*1.55;
        cc[i*8+2]=lerp(this.color.b,1,core*0.85)*1.55;cc[i*8+3]=fade*0.95;
        cc[i*8+4]=this.color.r*1.2;cc[i*8+5]=this.color.g*1.2;cc[i*8+6]=this.color.b*1.2;cc[i*8+7]=fade*0.48;
      }
      geo.attributes.position.needsUpdate=true;
      geo.attributes.color.needsUpdate=true;
    }};
}
var SPARK_N=QUALITY==="desktop"?920:540;
var sparkGeo=new THREE.BufferGeometry();
var sparkPos=new Float32Array(SPARK_N*3),sparkCol=new Float32Array(SPARK_N*3);
var sparks=[];
for(var si=0;si<SPARK_N;si++){sparks.push({life:0,x:0,y:-9,z:0,vx:0,vy:0,vz:0});sparkPos[si*3+1]=-9;}
sparkGeo.setAttribute("position",new THREE.BufferAttribute(sparkPos,3));
sparkGeo.setAttribute("color",new THREE.BufferAttribute(sparkCol,3));
var sparkPoints=new THREE.Points(sparkGeo,new THREE.PointsMaterial({size:0.118,map:spriteTex,transparent:true,
  vertexColors:true,depthWrite:false,blending:THREE.AdditiveBlending}));
sparkPoints.frustumCulled=false;scene.add(sparkPoints);
var sparkCursor=0;
function burst(x,y,z,colorHex,count,speed,up){
  var c=new THREE.Color(colorHex);
  for(var i=0;i<count;i++){
    var s=sparks[sparkCursor];sparkCursor=(sparkCursor+1)%SPARK_N;
    var ang=Math.random()*Math.PI*2,sp=speed*rand(0.35,1);
    s.life=rand(0.3,0.75);s.maxLife=s.life;
    s.x=x;s.y=y;s.z=z;
    s.vx=Math.cos(ang)*sp;s.vz=Math.sin(ang)*sp*0.55;s.vy=rand(0.2,1)*(up||2.2);
    s.cr=c.r;s.cg=c.g;s.cb=c.b;
    var idx=sparks.indexOf(s);
    sparkCol[idx*3]=c.r;sparkCol[idx*3+1]=c.g;sparkCol[idx*3+2]=c.b;
  }
  sparkGeo.attributes.color.needsUpdate=true;
}
function updateSparks(dt){
  for(var i=0;i<SPARK_N;i++){
    var s=sparks[i];
    if(s.life>0){
      s.life-=dt;s.vy-=7.5*dt;
      var drag=Math.exp(-2.4*dt);s.vx*=drag;s.vz*=drag;
      s.x+=s.vx*dt;s.y+=s.vy*dt;s.z+=s.vz*dt;
      if(s.y<0.24){s.y=0.24;s.vy*=-0.45;s.vx*=0.7;s.vz*=0.7;}
      var lr=clamp(s.life/(s.maxLife||0.4),0,1);
      /* cool from white-gold to ember red as it dies */
      sparkCol[i*3]=lerp(0.55,s.cr||1,lr)*lr;
      sparkCol[i*3+1]=lerp(0.08,s.cg||0.8,lr*lr)*lr;
      sparkCol[i*3+2]=lerp(0.02,s.cb||0.4,lr*lr*lr)*lr;
      if(s.life<=0)s.y=-9;
    }
    sparkPos[i*3]=s.x;sparkPos[i*3+1]=s.y;sparkPos[i*3+2]=s.z;
  }
  sparkGeo.attributes.position.needsUpdate=true;
  sparkGeo.attributes.color.needsUpdate=true;
}
var rings=[];
function spawnRing(x,y,z,colorHex){
  var m=new THREE.Mesh(new THREE.TorusGeometry(0.4,0.036,8,40),
    new THREE.MeshBasicMaterial({color:colorHex,transparent:true,opacity:0.95,depthWrite:false,blending:THREE.AdditiveBlending}));
  m.position.set(x,y,z);m.renderOrder=6;scene.add(m);
  rings.push({mesh:m,t:0});
}
function updateRings(dt){
  for(var i=rings.length-1;i>=0;i--){
    var r=rings[i];r.t+=dt;
    var s=(1+r.t*9.5)*(r.big||1);r.mesh.scale.set(s,s,s);
    r.mesh.material.opacity=Math.max(0,0.95-r.t*2.2);
    if(r.t>0.5){scene.remove(r.mesh);r.mesh.geometry.dispose();r.mesh.material.dispose();rings.splice(i,1);}
  }
}
function spawnGroundRing(x,colorHex,big){
  var m=new THREE.Mesh(new THREE.RingGeometry(0.42,0.52,40),
    new THREE.MeshBasicMaterial({color:colorHex,transparent:true,opacity:0.8,depthWrite:false,
      blending:THREE.AdditiveBlending,side:THREE.DoubleSide}));
  m.rotation.x=-Math.PI/2;m.position.set(x,PLATFORM_Y+0.03,0);m.renderOrder=4;scene.add(m);
  rings.push({mesh:m,t:0,ground:true,big:big?1.9:1});
}
/* dust puffs: pooled soft sprites that grow and fade */
var dustPool=[];
for(var dpi=0;dpi<80;dpi++){
  var dsp=new THREE.Sprite(new THREE.SpriteMaterial({map:spriteTex,color:0xa89070,transparent:true,
    opacity:0,depthWrite:false}));
  dsp.visible=false;scene.add(dsp);
  dustPool.push({sp:dsp,t:0,dur:0,vx:0,vy:0});
}
var dustCursor=0;
function spawnDust(x,y,count,spread,up,op){
  for(var i=0;i<count;i++){
    var d=dustPool[dustCursor];dustCursor=(dustCursor+1)%dustPool.length;
    d.t=0;d.dur=rand(0.45,0.85);
    d.sp.visible=true;
    d.sp.position.set(x+rand(-0.22,0.22),y+rand(0,0.14),rand(-0.16,0.3));
    var s0=rand(0.22,0.42);d.sp.scale.set(s0,s0*0.72,1);d.grow=rand(1.1,1.9);
    d.vx=rand(-spread,spread);d.vy=rand(0.25,up||0.8);
    d.op=(op==null?0.34:op);
    d.sp.material.opacity=d.op;
  }
}
function updateDust(dt){
  for(var i=0;i<dustPool.length;i++){
    var d=dustPool[i];if(!d.sp.visible)continue;
    d.t+=dt;
    if(d.t>=d.dur){d.sp.visible=false;d.sp.material.opacity=0;continue;}
    d.sp.position.x+=d.vx*dt;d.sp.position.y+=d.vy*dt;
    d.vy*=Math.exp(-2.2*dt);d.vx*=Math.exp(-1.6*dt);
    var g=1+d.grow*dt;d.sp.scale.x*=g;d.sp.scale.y*=g;
    d.sp.material.opacity=(d.op||0.34)*(1-d.t/d.dur);
  }
}
/* slash arc: crescent sweep flash on strike */
function slashTexture(){
  var c=document.createElement("canvas");c.width=c.height=256;
  var g=c.getContext("2d");
  g.translate(128,128);
  for(var i=0;i<26;i++){
    var u=i/25,r=34+u*86;
    g.beginPath();
    g.arc(0,0,r,-0.25,2.05);
    var grad=g.createLinearGradient(-r,0,r,0);
    grad.addColorStop(0,"rgba(255,255,255,0)");
    grad.addColorStop(0.55,"rgba(255,255,255,"+(0.3*(1-u*0.55))+")");
    grad.addColorStop(1,"rgba(255,255,255,"+(1.0*(1-u*0.7))+")");
    g.strokeStyle=grad;g.lineWidth=7.5;g.lineCap="round";g.stroke();
  }
  var t=new THREE.CanvasTexture(c);return t;
}
var slashTex=slashTexture();
var slashPool=[];
for(var sli=0;sli<10;sli++){
  var slm=new THREE.Mesh(new THREE.PlaneGeometry(2.1,2.1),
    new THREE.MeshBasicMaterial({color:0xffffff,map:slashTex,transparent:true,opacity:0,depthWrite:false,
      blending:THREE.AdditiveBlending,side:THREE.DoubleSide}));
  slm.visible=false;slm.renderOrder=6;scene.add(slm);
  slashPool.push({mesh:slm,t:0,dur:0.2});
}
var slashCursor=0;
function spawnSlash(f,colorHex,heavy,angle){
  var s=slashPool[slashCursor];slashCursor=(slashCursor+1)%slashPool.length;
  s.t=0;s.dur=heavy?0.32:0.24;
  s.mesh.visible=true;
  s.mesh.material.color.setHex(colorHex);
  s.mesh.position.set(f.x+f.facing*0.55,PLATFORM_Y+f.y+1.28,0.32);
  s.mesh.rotation.set(0,0,(angle||0)+(f.facing>0?0:Math.PI));
  s.mesh.scale.setScalar(heavy?1.7:1.35);
  if(f.facing<0)s.mesh.scale.x*=-1;
}
function updateSlashes(dt){
  for(var i=0;i<slashPool.length;i++){
    var s=slashPool[i];if(!s.mesh.visible)continue;
    s.t+=dt;
    if(s.t>=s.dur){s.mesh.visible=false;s.mesh.material.opacity=0;continue;}
    var u=s.t/s.dur;
    s.mesh.material.opacity=0.78*(1-u)*(1-u);
    var g=1+2.6*dt;s.mesh.scale.x*=g;s.mesh.scale.y*=g;
    s.mesh.rotation.z+=dt*3.2*(s.mesh.scale.x<0?-1:1);
  }
}
/* afterimage streaks for dash / ult */
var streakPool=[];
for(var sti2=0;sti2<16;sti2++){
  var stm=new THREE.Mesh(new THREE.PlaneGeometry(0.62,1.72),
    new THREE.MeshBasicMaterial({color:0xffffff,transparent:true,opacity:0,depthWrite:false,
      blending:THREE.AdditiveBlending,side:THREE.DoubleSide}));
  stm.visible=false;stm.renderOrder=4;scene.add(stm);
  streakPool.push({mesh:stm,t:0});
}
var streakCursor=0;
function spawnStreak(f,colorHex){
  var s=streakPool[streakCursor];streakCursor=(streakCursor+1)%streakPool.length;
  s.t=0;s.mesh.visible=true;
  s.mesh.material.color.setHex(colorHex);
  s.mesh.material.opacity=0.30;
  s.mesh.position.set(f.x,PLATFORM_Y+f.y+0.92,0.05);
  s.mesh.rotation.z=clamp(-f.vx*0.045,-0.4,0.4);
}
function updateStreaks(dt){
  for(var i=0;i<streakPool.length;i++){
    var s=streakPool[i];if(!s.mesh.visible)continue;
    s.t+=dt;
    s.mesh.material.opacity=Math.max(0,0.30-s.t*0.85);
    s.mesh.scale.x=1+s.t*1.6;
    if(s.t>0.38){s.mesh.visible=false;s.mesh.scale.x=1;}
  }
}
/* meteor streak: a long gradient ribbon from dash start to dash end,
   the 流星拖尾 of 流星趕月's pass-through strikes */
function meteorTexture(){
  var c=document.createElement("canvas");c.width=256;c.height=64;
  var g=c.getContext("2d");
  var grad=g.createLinearGradient(0,0,256,0);
  grad.addColorStop(0,"rgba(255,255,255,0)");
  grad.addColorStop(0.55,"rgba(255,255,255,.28)");
  grad.addColorStop(0.88,"rgba(255,255,255,.85)");
  grad.addColorStop(1,"rgba(255,255,255,1)");
  g.fillStyle=grad;
  g.beginPath();
  g.moveTo(0,32);g.quadraticCurveTo(150,6,256,26);g.lineTo(256,38);
  g.quadraticCurveTo(150,58,0,32);g.fill();
  var core=g.createLinearGradient(0,0,256,0);
  core.addColorStop(0,"rgba(255,255,255,0)");
  core.addColorStop(1,"rgba(255,255,255,.95)");
  g.fillStyle=core;g.fillRect(60,29.5,196,5);
  return new THREE.CanvasTexture(c);
}
var meteorTex=meteorTexture();
var meteorPool=[];
for(var mti=0;mti<10;mti++){
  var mtm=new THREE.Mesh(new THREE.PlaneGeometry(1,0.62),
    new THREE.MeshBasicMaterial({color:0xffffff,map:meteorTex,transparent:true,opacity:0,
      depthWrite:false,blending:THREE.AdditiveBlending,side:THREE.DoubleSide}));
  mtm.visible=false;mtm.renderOrder=6;scene.add(mtm);
  meteorPool.push({mesh:mtm,t:0,dur:0.34});
}
var meteorCursor=0;
function spawnMeteor(x1,y1,x2,y2,colorHex,big){
  var dx=x2-x1,dy=y2-y1,len=Math.sqrt(dx*dx+dy*dy);
  if(len<0.35)return;
  var m=meteorPool[meteorCursor];meteorCursor=(meteorCursor+1)%meteorPool.length;
  m.t=0;m.dur=big?0.5:0.34;
  m.mesh.visible=true;
  m.mesh.material.color.setHex(colorHex);
  m.mesh.material.opacity=big?1:0.92;
  m.mesh.position.set((x1+x2)/2,(y1+y2)/2,0.38);
  m.mesh.rotation.set(0,0,Math.atan2(dy,dx));
  m.mesh.scale.set(len+0.9,big?1.7:1.15,1);
}
function updateMeteors(dt){
  for(var i=0;i<meteorPool.length;i++){
    var m=meteorPool[i];if(!m.mesh.visible)continue;
    m.t+=dt;
    if(m.t>=m.dur){m.mesh.visible=false;m.mesh.material.opacity=0;continue;}
    var u=m.t/m.dur;
    m.mesh.material.opacity=(1-u)*(1-u)*0.95;
    m.mesh.scale.y*=1+1.8*dt;
  }
}
/* dodge afterimages + speed lines */
function spawnGhost(f){
  if(!f.ghostPool||!f.ghostPool.length)return;
  var g=f.ghostPool[f.ghostCursor];f.ghostCursor=(f.ghostCursor+1)%f.ghostPool.length;
  g.t=0;g.active=true;g.sx=f.x;g.sy=f.y;
  g.mat.opacity=0.26;
  for(var i=0;i<g.meshes.length;i++){
    g.meshes[i].visible=true;
    g.meshes[i].position.set(0,0,-0.03);
  }
}
function updateGhosts(f,dt){
  if(!f.ghostPool)return;
  for(var i=0;i<f.ghostPool.length;i++){
    var g=f.ghostPool[i];if(!g.active)continue;
    g.t+=dt;
    var u=g.t/g.dur;
    if(u>=1){g.active=false;g.mat.opacity=0;
      for(var j=0;j<g.meshes.length;j++)g.meshes[j].visible=false;continue;}
    g.mat.opacity=0.26*Math.pow(1-u,1.1);
    for(var k=0;k<g.meshes.length;k++)
      g.meshes[k].position.set(g.sx-f.x,g.sy-f.y,-0.03);
  }
}
var speedPool=[];
for(var spi=0;spi<28;spi++){
  var spm=new THREE.Mesh(new THREE.PlaneGeometry(0.62,0.035),
    new THREE.MeshBasicMaterial({color:0xffffff,transparent:true,opacity:0,depthWrite:false,
      blending:THREE.AdditiveBlending,side:THREE.DoubleSide}));
  spm.visible=false;spm.renderOrder=6;scene.add(spm);
  speedPool.push({mesh:spm,t:0,dur:0.3,vx:0});
}
var speedCursor=0;
function spawnSpeedLines(f){
  var dir=f.dodgeDir||-f.facing;
  for(var i=0;i<9;i++){
    var s=speedPool[speedCursor];speedCursor=(speedCursor+1)%speedPool.length;
    s.t=0;s.dur=rand(0.22,0.36);s.vx=-dir*rand(5.5,9);
    s.mesh.visible=true;
    s.mesh.material.color.setHex(i%3===0?0xffffff:f.cfg.trail);
    s.mesh.material.opacity=rand(0.35,0.65);
    s.mesh.position.set(f.x+dir*rand(-0.2,0.9),PLATFORM_Y+f.y+rand(0.2,1.7),0.4);
    s.mesh.scale.set(rand(0.7,1.9),1,1);
  }
}
function updateSpeedLines(dt){
  for(var i=0;i<speedPool.length;i++){
    var s=speedPool[i];if(!s.mesh.visible)continue;
    s.t+=dt;
    if(s.t>=s.dur){s.mesh.visible=false;s.mesh.material.opacity=0;continue;}
    s.mesh.position.x+=s.vx*dt;
    s.mesh.material.opacity*=Math.exp(-7*dt);
  }
}
/* hit flash sprites: radial pop at impact point */
var hitFlashPool=[];
for(var hfi=0;hfi<12;hfi++){
  var hfs=new THREE.Sprite(new THREE.SpriteMaterial({map:spriteTex,color:0xffffff,transparent:true,
    opacity:0,depthWrite:false,blending:THREE.AdditiveBlending}));
  hfs.visible=false;hfs.renderOrder=7;scene.add(hfs);
  hitFlashPool.push({sp:hfs,t:0,dur:0.2,max:1});
}
var hitFlashCursor=0;
function spawnHitFlash(x,y,colorHex,scale){
  var h=hitFlashPool[hitFlashCursor];hitFlashCursor=(hitFlashCursor+1)%hitFlashPool.length;
  h.t=0;h.max=scale||1;h.sp.visible=true;
  h.sp.material.color.setHex(colorHex);
  h.sp.position.set(x,y,0.42);
  h.sp.scale.set(0.3,0.3,1);
  h.sp.material.opacity=0.95;
}
function updateHitFlashes(dt){
  for(var i=0;i<hitFlashPool.length;i++){
    var h=hitFlashPool[i];if(!h.sp.visible)continue;
    h.t+=dt;
    var u=h.t/h.dur;
    if(u>=1){h.sp.visible=false;h.sp.material.opacity=0;continue;}
    var sc=(0.35+u*2.1)*h.max;
    h.sp.scale.set(sc,sc,1);
    h.sp.material.opacity=0.95*(1-u)*(1-u);
  }
}
/* drifting autumn leaves for environment life */
var leafPool=[];
if(!reducedMotion){
  var leafColors=[0xd98a3c,0xc25e2e,0xe8b45a,0xa8432a];
  for(var lfi=0;lfi<(QUALITY==="desktop"?36:20);lfi++){
    var leaf=new THREE.Mesh(new THREE.PlaneGeometry(0.09,0.13),
      new THREE.MeshBasicMaterial({color:leafColors[lfi%4],transparent:true,opacity:0.88,
        side:THREE.DoubleSide,depthWrite:false}));
    leaf.position.set(rand(-11,11),rand(0.3,5.6),rand(-4.5,3.5));
    leaf.rotation.set(rand(0,3),rand(0,3),rand(0,3));
    scene.add(leaf);
    leafPool.push({mesh:leaf,vy:rand(0.22,0.48),phase:rand(0,9),spin:rand(0.8,2.4),
      bx:0,by:0,burstT:0});
  }
}
function updateLeaves(dt,time){
  for(var i=0;i<leafPool.length;i++){
    var L=leafPool[i],m=L.mesh;
    if(L.burstT>0){ /* blown outward by a shockwave, then settles back to drift */
      L.burstT-=dt;
      m.position.x+=L.bx*dt;m.position.y+=L.by*dt;
      L.by-=3.4*dt;
      var drag=Math.exp(-2.6*dt);L.bx*=drag;
      m.rotation.x+=L.spin*4.2*dt;m.rotation.y+=L.spin*3.1*dt;m.rotation.z+=L.spin*2.2*dt;
      if(m.position.y<0.26){m.position.y=0.26;L.by=Math.abs(L.by)*0.25;}
      continue;
    }
    m.position.y-=L.vy*dt;
    m.position.x+=(Math.sin(time*1.3+L.phase)*0.35-0.22)*dt;
    m.position.z+=Math.cos(time*0.9+L.phase)*0.12*dt;
    m.rotation.x+=L.spin*dt;m.rotation.y+=L.spin*0.7*dt;m.rotation.z+=L.spin*0.4*dt;
    if(m.position.y<0.24){
      m.position.set(rand(-11,11),rand(4.6,6.0),rand(-4.5,3.5));
    }
    if(m.position.x<-12)m.position.x=12;
  }
}
/* final-strike shockwave blows the arena's fallen leaves outward */
function burstLeaves(x,y,dir){
  var n=Math.min(leafPool.length,18);
  for(var i=0;i<n;i++){
    var L=leafPool[(Math.random()*leafPool.length)|0];
    if(L.burstT>0)continue;
    L.mesh.position.set(x+rand(-0.7,0.7),y+rand(-0.5,0.9),rand(0,0.7));
    L.bx=dir*rand(2.2,5.6)+rand(-1.2,1.2);
    L.by=rand(1.6,4.2);
    L.burstT=rand(0.9,1.5);
  }
}
var flashLevel=0,fovPunch=0,bloomPulse=0;
function screenFlash(v){flashLevel=Math.max(flashLevel,v);}
/* 打擊感總開關：頓幀 + 方向性鏡頭衝擊（朝砍擊方向推、彈簧回彈）
   + 震屏 + 閃白 + FOV punch，依傷害分三級。dir = 砍擊方向 ±1。 */
var camKick={x:0,y:0,vx:0,vy:0};
function impactFeedback(dir,dmg){
  var tier=dmg>=14?2:(dmg>=10?1:0);
  game.hitstop=Math.max(game.hitstop,[0.10,0.14,0.20][tier]);
  if(!reducedMotion){
    game.shake=Math.max(game.shake,[0.30,0.48,0.68][tier]);
    camKick.vx+=(dir||1)*[1.5,2.4,3.4][tier];
    camKick.vy+=[0.35,0.55,0.8][tier];
    fovPunch=Math.max(fovPunch,[1.4,2.6,3.6][tier]);
  }
  screenFlash([0.34,0.5,0.68][tier]);
  bloomPulse=Math.max(bloomPulse,[0.5,0.75,0.95][tier]);
}

/* ================= Audio (synthesized) ================= */
var AC=null,masterGain=null,sfxGain=null,musicGain=null,muted=false;
var reverbIn=null;
function makeImpulse(dur,decay){
  var sr=AC.sampleRate,n=Math.floor(sr*dur),buf=AC.createBuffer(2,n,sr);
  for(var ch=0;ch<2;ch++){
    var d=buf.getChannelData(ch),lp=0;
    for(var i=0;i<n;i++){
      var w=(Math.random()*2-1)*Math.pow(1-i/n,decay);
      lp+=0.32*(w-lp); /* darken the tail: hall, not hiss */
      d[i]=lp*1.6;
    }
  }
  return buf;
}
function ensureAudio(){
  if(!AC){
    try{
      AC=new (window.AudioContext||window.webkitAudioContext)();
      masterGain=AC.createGain();masterGain.gain.value=muted?0:0.95;
      var comp=AC.createDynamicsCompressor();
      comp.threshold.value=-14;comp.knee.value=18;comp.ratio.value=5;
      comp.attack.value=0.003;comp.release.value=0.24;
      masterGain.connect(comp);comp.connect(AC.destination);
      /* 江湖空間感：程式生成的 convolver 殘響 + 短延遲回聲。
         musicGain / sfxGain 是乾聲匯流排，同時送一份進殘響。 */
      reverbIn=AC.createGain();reverbIn.gain.value=1;
      var verb=AC.createConvolver();verb.buffer=makeImpulse(2.9,2.6);
      var verbWet=AC.createGain();verbWet.gain.value=0.5;
      var verbLp=AC.createBiquadFilter();verbLp.type="lowpass";verbLp.frequency.value=3400;
      reverbIn.connect(verb);verb.connect(verbLp);verbLp.connect(verbWet);
      verbWet.connect(masterGain);
      var echo=AC.createDelay(1);echo.delayTime.value=0.31;
      var echoFb=AC.createGain();echoFb.gain.value=0.3;
      var echoLp=AC.createBiquadFilter();echoLp.type="lowpass";echoLp.frequency.value=2200;
      var echoWet=AC.createGain();echoWet.gain.value=0.16;
      reverbIn.connect(echo);echo.connect(echoLp);echoLp.connect(echoFb);
      echoFb.connect(echo);echoLp.connect(echoWet);echoWet.connect(masterGain);
      sfxGain=AC.createGain();sfxGain.gain.value=0.95;sfxGain.connect(masterGain);
      var sfxSend=AC.createGain();sfxSend.gain.value=0.16;
      sfxGain.connect(sfxSend);sfxSend.connect(reverbIn);
      musicGain=AC.createGain();musicGain.gain.value=0;musicGain.connect(masterGain);
      var musSend=AC.createGain();musSend.gain.value=0.55;
      musicGain.connect(musSend);musSend.connect(reverbIn);
    }catch(e){}
  }
  if(AC&&AC.state==="suspended"){try{var rp=AC.resume();if(rp&&rp.catch)rp.catch(function(){});}catch(e){}}
  if(AC)startMusic();
}
function setMuted(m){
  muted=!!m;
  try{getRoomBackend().store.setItem("shuangjian.mute.v1",muted?"1":"0");}catch(e){}
  if(masterGain&&AC)masterGain.gain.setTargetAtTime(muted?0:0.95,AC.currentTime,0.03);
  var b=document.getElementById("btnMute");
  if(b)b.textContent=muted?"♪ 聲音關":"♪ 聲音開";
}
function buzz(ms){
  try{if(!reducedMotion&&navigator.vibrate)navigator.vibrate(ms);}catch(e){}
}
function tone(freq,dur,type,vol,slideTo){
  if(!AC)return;
  var o=AC.createOscillator(),g=AC.createGain(),t=AC.currentTime;
  o.type=type||"sine";o.frequency.setValueAtTime(freq,t);
  if(slideTo)o.frequency.exponentialRampToValueAtTime(Math.max(20,slideTo),t+dur);
  g.gain.setValueAtTime(vol||0.12,t);g.gain.exponentialRampToValueAtTime(0.0001,t+dur);
  o.connect(g);g.connect(sfxGain||AC.destination);o.start(t);o.stop(t+dur+0.02);
}
function noiseBurst(dur,filterFreq,vol,type,sweepTo){
  if(!AC)return;
  var n=Math.floor(AC.sampleRate*dur),buf=AC.createBuffer(1,n,AC.sampleRate),d=buf.getChannelData(0);
  for(var i=0;i<n;i++)d[i]=(Math.random()*2-1)*(1-i/n);
  var src=AC.createBufferSource();src.buffer=buf;
  var f=AC.createBiquadFilter();f.type=type||"bandpass";f.Q.value=1.4;
  var t=AC.currentTime;
  f.frequency.setValueAtTime(filterFreq,t);
  if(sweepTo)f.frequency.exponentialRampToValueAtTime(Math.max(40,sweepTo),t+dur);
  var g=AC.createGain();g.gain.value=vol;
  src.connect(f);f.connect(g);g.connect(sfxGain||AC.destination);src.start();
}
var SFX={
  swing:function(heavy,sharp){
    /* blade whoosh: band sweep down + airy hiss + body tone; pitch
       randomised per swing so consecutive cuts never sound cloned.
       緋衣客's lighter blade whistles higher and shorter. */
    var m=(sharp?1.4:1)*(0.92+Math.random()*0.18);
    noiseBurst(heavy?0.3:0.19,(heavy?2400:3100)*m,heavy?0.3:0.2,"bandpass",(heavy?340:560)*m);
    noiseBurst(heavy?0.2:0.13,4600*m,heavy?0.08:0.055,"highpass",2200*m);
    tone((heavy?210:315)*m,heavy?0.24:0.15,"triangle",heavy?0.11:0.065,(heavy?92:142)*m);
  },
  hit:function(heavy){
    /* 打擊感核心：中頻「肉感」衝擊（150–400Hz，手機喇叭放得出來）
       + 低頻體感 + 隨機音高金屬層，每一刀都不一樣。 */
    var r=0.9+Math.random()*0.22;
    noiseBurst(0.07,2100*r,heavy?0.34:0.26,"bandpass",700*r);      /* 斬入瞬態 */
    noiseBurst(0.16,820*r,heavy?0.36:0.26,"bandpass",200);          /* 肉感噪聲 */
    tone((heavy?205:262)*r,0.16,"triangle",heavy?0.42:0.32,(heavy?72:96)*r); /* 中頻肉 */
    tone((heavy?132:164)*r,0.22,"sine",heavy?0.4:0.28,52);          /* 胸腔體感 */
    tone(heavy?62:78,heavy?0.42:0.26,"sine",heavy?0.3:0.18,34);     /* sub 墊底 */
    tone(1175*r,heavy?0.24:0.15,"sine",heavy?0.075:0.05,1108*r);    /* 鋼口 */
    tone(1760*r,heavy?0.17:0.1,"sine",heavy?0.05:0.032,1650*r);
    if(heavy)tone(2349*r,0.2,"sine",0.04,2200*r);
  },
  block:function(){
    /* steel on steel: randomised partials + scrape + a dull body knock */
    var r=0.92+Math.random()*0.18;
    tone(1470*r,0.18,"square",0.05,1120*r);tone(2210*r,0.14,"sine",0.065,1880*r);
    tone(2940*r,0.1,"sine",0.04,2700*r);
    tone(196*r,0.13,"triangle",0.16,98*r);
    noiseBurst(0.09,4200*r,0.15,"highpass",2600*r);
    noiseBurst(0.12,2200*r,0.09,"bandpass",850*r);
  },
  parry:function(){
    var r=0.95+Math.random()*0.12;
    tone(2093*r,0.45,"sine",0.17,3136*r);tone(3136*r,0.36,"sine",0.09,4186*r);
    tone(1046*r,0.3,"triangle",0.1,1568*r);tone(262*r,0.2,"triangle",0.18,131*r);
    noiseBurst(0.12,4800*r,0.09,"highpass",2800*r);
  },
  dodge:function(back){
    /* forward roll: low ground whoosh; backflip: rising air sweep */
    if(back){noiseBurst(0.34,520,0.11,"bandpass",2100);tone(392,0.3,"sine",0.045,784);}
    else noiseBurst(0.2,1100,0.09,"bandpass",320);
  },
  jump:function(){noiseBurst(0.13,700,0.05,"bandpass",300);},
  land:function(){noiseBurst(0.1,260,0.1,"lowpass");},
  ult:function(){
    tone(196,0.55,"sawtooth",0.07,784);tone(392,0.5,"sine",0.1,1568);
    noiseBurst(0.5,600,0.15,"bandpass",2600);
  },
  ultCharge:function(){ /* held-breath riser under the slow-motion charge */
    tone(98,0.5,"sine",0.16,196);tone(147,0.5,"triangle",0.08,294);
    noiseBurst(0.48,420,0.10,"bandpass",1800);
  },
  ultSlash:function(i){ /* each pass-through cut, pitch climbing + jitter */
    var base=(820+i*150)*(0.94+Math.random()*0.12);
    noiseBurst(0.16,3800,0.24,"bandpass",650);
    tone(base,0.18,"sine",0.08,base*1.5);
    tone(base*1.5,0.12,"sine",0.045,base*2);
    tone(220+i*24,0.13,"triangle",0.16,104); /* 肉感層 */
  },
  ultFinal:function(){ /* closing strike: sub boom + steel shatter + air blast */
    tone(64,0.7,"sine",0.38,30);tone(128,0.4,"triangle",0.22,48);
    noiseBurst(0.5,300,0.30,"lowpass",70);
    noiseBurst(0.28,5200,0.16,"highpass",1600);
    tone(2093,0.5,"sine",0.08,1568);tone(3136,0.36,"sine",0.05,2349);
  },
  ko:function(){tone(90,0.85,"sine",0.34,36);noiseBurst(0.55,320,0.25,"lowpass",80);},
  round:function(){tone(392,0.35,"triangle",0.14);setTimeout(function(){tone(587,0.45,"triangle",0.14);},160);}
};

/* ================= Battle music (synthesized, no audio files) =================
   笑傲江湖風格的原創江湖曲：琴簫合奏、羽調五聲、豪邁主題有起承轉合，
   16 小節一段（A 起／B 承／C 轉／D 合）才循環，不複製任何現成旋律。
   和弦根音走動 Dm–Bb–F–C（轉段 Gm），古箏在中音域（MIDI 50–74）
   以力度變化、刮奏、輪指伴奏，蕭吹主旋律（最高 D5，不刺耳），
   低音弦樂墊底、戰鼓與鑼點綴，全部經殘響／回聲匯流排。
   選單 = 同主題慢版稀疏編曲；戰鬥 = 加快、加鼓、加層；
   任一方低血量或連段 >=3 時自動再加一層鼓與古箏十六分音。 */
var music={on:false,step:0,bar:0,nextT:0,bpm:66,timer:null};
var pluckCache={},noiseBufCache=null;
function pluckBuffer(midi,variant){
  var key=midi+"_"+variant;
  if(pluckCache[key])return pluckCache[key];
  var sr=AC.sampleRate,dur=2.4,n=Math.floor(sr*dur);
  var buf=AC.createBuffer(1,n,sr),d=buf.getChannelData(0);
  var freq=440*Math.pow(2,(midi-69)/12);
  var period=Math.max(2,Math.round(sr/freq));
  var ring=new Float32Array(period);
  for(var i=0;i<period;i++)
    ring[i]=(Math.random()*2-1)*(1-0.3*i/period)*(0.75+0.25*Math.sin(i/period*Math.PI));
  var decay=clamp(0.999-freq/11000,0.994,0.9988),idx=0,peak=0;
  for(var j=0;j<n;j++){
    var cur=ring[idx],nxt=ring[(idx+1)%period];
    ring[idx]=decay*0.5*(cur+nxt);
    d[j]=cur;if(Math.abs(cur)>peak)peak=Math.abs(cur);
    idx=(idx+1)%period;
  }
  var norm=peak>0?0.82/peak:1,fadeStart=n-Math.floor(sr*0.3);
  for(var k=0;k<n;k++){d[k]*=norm;if(k>fadeStart)d[k]*=(n-k)/(n-fadeStart);}
  pluckCache[key]=buf;return buf;
}
function guzheng(midi,t,vol){
  if(!AC||!musicGain)return;
  midi=clamp(Math.round(midi),50,74);
  var src=AC.createBufferSource();
  src.buffer=pluckBuffer(midi,(Math.random()*3)|0); /* 三種撥弦取樣輪替 */
  src.playbackRate.value=0.998+Math.random()*0.004;
  var f=AC.createBiquadFilter();f.type="lowpass";
  f.frequency.value=2600+vol*5200; /* 力度大才亮，弱音溫潤 */
  var g=AC.createGain();g.gain.value=vol;
  src.connect(f);f.connect(g);g.connect(musicGain);src.start(t);
}
function guzhengGliss(fromMidi,toMidi,t,vol){
  var n=7;
  for(var i=0;i<n;i++){
    var m=fromMidi+(toMidi-fromMidi)*i/(n-1);
    guzheng(m,t+i*0.038,vol*(0.55+0.45*i/(n-1)));
  }
}
function sharedNoise(){
  if(noiseBufCache)return noiseBufCache;
  var sr=AC.sampleRate,buf=AC.createBuffer(1,sr,sr),d=buf.getChannelData(0);
  for(var i=0;i<sr;i++)d[i]=Math.random()*2-1;
  noiseBufCache=buf;return buf;
}
function xiao(midi,t,dur,vol){
  if(!AC||!musicGain)return;
  midi=clamp(midi,57,74); /* 中音域主旋律，絕不衝哨子區 */
  var freq=440*Math.pow(2,(midi-69)/12);
  var atk=Math.min(0.3,dur*0.32),rel=Math.min(0.45,dur*0.4);
  var g=AC.createGain();
  g.gain.setValueAtTime(0,t);
  g.gain.linearRampToValueAtTime(vol,t+atk);
  g.gain.setValueAtTime(vol,Math.max(t+atk,t+dur-rel));
  g.gain.linearRampToValueAtTime(0,t+dur);
  var lp=AC.createBiquadFilter();lp.type="lowpass";lp.frequency.value=2600;
  g.connect(lp);lp.connect(musicGain);
  [[1,1],[2,0.13],[3,0.035]].forEach(function(h){
    var o=AC.createOscillator();o.type="sine";
    o.frequency.setValueAtTime(freq*h[0]*0.988,t); /* 滑音入音 */
    o.frequency.exponentialRampToValueAtTime(freq*h[0],t+0.16);
    var og=AC.createGain();og.gain.value=h[1];
    o.connect(og);og.connect(g);o.start(t);o.stop(t+dur+0.05);
    if(h[0]===1&&dur>0.55){
      var lfo=AC.createOscillator();lfo.frequency.value=4.9;
      var lg=AC.createGain();
      lg.gain.setValueAtTime(0,t);
      lg.gain.linearRampToValueAtTime(freq*0.006,t+Math.min(1,dur*0.7));
      lfo.connect(lg);lg.connect(o.frequency);
      lfo.start(t);lfo.stop(t+dur+0.05);
    }
  });
  var ns=AC.createBufferSource();ns.buffer=sharedNoise();ns.loop=true;
  var bp=AC.createBiquadFilter();bp.type="bandpass";bp.frequency.value=freq*2;bp.Q.value=6;
  var ng=AC.createGain();
  ng.gain.setValueAtTime(0,t);
  ng.gain.linearRampToValueAtTime(vol*0.32,t+atk);
  ng.gain.setValueAtTime(vol*0.32,Math.max(t+atk,t+dur-rel));
  ng.gain.linearRampToValueAtTime(0,t+dur);
  ns.connect(bp);bp.connect(ng);ng.connect(musicGain);
  ns.start(t);ns.stop(t+dur+0.05);
}
/* 低音弦樂墊：兩支微失諧鋸齒波經低通，慢起慢收，墊住和弦根音與五音 */
function stringPad(rootMidi,t,dur,vol){
  if(!AC||!musicGain)return;
  [rootMidi,rootMidi+7].forEach(function(m,vi){
    var freq=440*Math.pow(2,(m-69)/12);
    [-4,4].forEach(function(cents){
      var o=AC.createOscillator();o.type="sawtooth";
      o.frequency.value=freq;o.detune.value=cents;
      var lp=AC.createBiquadFilter();lp.type="lowpass";lp.frequency.value=820;
      var g=AC.createGain();
      g.gain.setValueAtTime(0,t);
      g.gain.linearRampToValueAtTime(vol*(vi?0.55:1),t+dur*0.3);
      g.gain.setValueAtTime(vol*(vi?0.55:1),t+dur*0.72);
      g.gain.linearRampToValueAtTime(0,t+dur);
      o.connect(lp);lp.connect(g);g.connect(musicGain);
      o.start(t);o.stop(t+dur+0.05);
    });
  });
}
function drumHit(t,vol,deep){
  if(!AC||!musicGain)return;
  var o=AC.createOscillator(),g=AC.createGain();
  o.type="sine";
  o.frequency.setValueAtTime(deep?138:178,t);
  o.frequency.exponentialRampToValueAtTime(deep?47:64,t+0.2);
  g.gain.setValueAtTime(vol,t);
  g.gain.exponentialRampToValueAtTime(0.0001,t+0.38);
  o.connect(g);g.connect(musicGain);o.start(t);o.stop(t+0.4);
  var ns=AC.createBufferSource();ns.buffer=sharedNoise();
  var bp=AC.createBiquadFilter();bp.type="bandpass";
  bp.frequency.value=deep?300:520;bp.Q.value=0.9;
  var ng=AC.createGain();
  ng.gain.setValueAtTime(vol*0.5,t);
  ng.gain.exponentialRampToValueAtTime(0.0001,t+0.1);
  ns.connect(bp);bp.connect(ng);ng.connect(musicGain);
  ns.start(t);ns.stop(t+0.12);
}
function gongHit(t,vol){
  if(!AC||!musicGain)return;
  [196,294.5,392.7,523.9].forEach(function(fr,i){
    var o=AC.createOscillator();o.type="sine";o.frequency.value=fr;
    var g=AC.createGain();
    g.gain.setValueAtTime(vol/(i+1),t);
    g.gain.exponentialRampToValueAtTime(0.0001,t+1.5-i*0.22);
    o.connect(g);g.connect(musicGain);o.start(t);o.stop(t+1.6);
  });
  var ns=AC.createBufferSource();ns.buffer=sharedNoise();
  var hp=AC.createBiquadFilter();hp.type="highpass";hp.frequency.value=5200;
  var ng=AC.createGain();
  ng.gain.setValueAtTime(vol*0.35,t);
  ng.gain.exponentialRampToValueAtTime(0.0001,t+0.5);
  ns.connect(hp);hp.connect(ng);ng.connect(musicGain);
  ns.start(t);ns.stop(t+0.55);
}
function woodTick(t,vol){
  if(!AC||!musicGain)return;
  var ns=AC.createBufferSource();ns.buffer=sharedNoise();
  var bp=AC.createBiquadFilter();bp.type="bandpass";bp.frequency.value=1650;bp.Q.value=8;
  var g=AC.createGain();
  g.gain.setValueAtTime(vol,t);
  g.gain.exponentialRampToValueAtTime(0.0001,t+0.055);
  ns.connect(bp);bp.connect(g);g.connect(musicGain);
  ns.start(t);ns.stop(t+0.06);
}
/* 16 小節原創主題。chord: [低音根音, 古箏和弦音(中音域)]；
   lead: 蕭主旋律 [八分音位置, MIDI, 長度(八分音)]，句句有休止呼吸。 */
var SONG=[
 {root:50,tones:[57,62,65,69],lead:[[0,69,2],[2,74,2],[4,72,1],[5,69,3]]},        /* Dm 起 */
 {root:50,tones:[57,62,65,69],lead:[[0,65,2],[2,69,2],[4,62,4]]},                  /* Dm */
 {root:46,tones:[58,62,65,69],lead:[[0,65,2],[2,62,2],[4,65,1],[5,69,3]]},        /* Bb */
 {root:53,tones:[57,60,65,69],lead:[[0,72,3],[3,69,1],[4,65,4]]},                  /* F */
 {root:50,tones:[57,62,65,69],lead:[[0,74,2],[2,72,1],[3,69,1],[4,65,2],[6,69,2]]},/* Dm 承 */
 {root:50,tones:[57,62,65,69],lead:[[0,74,4],[4,72,2],[6,69,2]]},                  /* Dm */
 {root:48,tones:[55,60,64,67],lead:[[0,67,2],[2,72,2],[4,69,1],[5,67,3]]},        /* C */
 {root:48,tones:[55,60,64,67],lead:[[0,64,2],[2,67,2],[4,69,4]]},                  /* C */
 {root:50,tones:[57,62,65,69],lead:[[0,74,1],[1,72,1],[2,69,2],[4,74,2],[6,72,2]]},/* Dm 轉 */
 {root:46,tones:[58,62,65,69],lead:[[0,69,2],[2,65,2],[4,62,2],[6,65,2]]},        /* Bb */
 {root:53,tones:[57,60,65,69],lead:[[0,69,3],[3,72,1],[4,74,2],[6,72,2]]},        /* F */
 {root:48,tones:[55,60,64,67],lead:[[0,72,2],[2,69,2],[4,67,4]]},                  /* C */
 {root:55,tones:[55,58,62,67],lead:[[0,67,2],[2,69,2],[4,74,2],[6,72,2]]},        /* Gm */
 {root:50,tones:[57,62,65,69],lead:[[0,69,2],[2,65,2],[4,62,2],[6,65,2]]},        /* Dm */
 {root:46,tones:[58,62,65,69],lead:[[0,65,1],[1,69,1],[2,72,2],[4,69,2],[6,65,2]]},/* Bb 合 */
 {root:50,tones:[57,62,65,69],lead:[[0,62,8]]}                                     /* Dm 收 */
];
function musicBattle(){
  return typeof game!=="undefined"&&(game.phase==="fight"||game.phase==="intro"||
    game.phase==="roundEnd");
}
function musicIntensity(){
  if(!musicBattle()||typeof fighters==="undefined")return 0;
  var low=Math.min(fighters[0].hp,fighters[1].hp);
  return (low<=35||comboState.count>=3)?1:0;
}
function scheduleStep(step,t){
  var battle=musicBattle(),bar=music.bar%16,hot=musicIntensity();
  var stepDur=60/music.bpm/2,barDur=stepDur*8;
  var ch=SONG[bar];
  if(step===0){
    stringPad(ch.root,t,barDur*1.02,battle?0.05:0.038);
    guzheng(ch.root,t,battle?0.34:0.26); /* 低音弦定根 */
    if(bar%4===0){
      if(battle)gongHit(t,0.055);
      else guzhengGliss(ch.tones[0],ch.tones[3]+5,t,0.1);
    }
    if(bar===15)guzhengGliss(ch.tones[3]+5,ch.tones[0],t+stepDur*4,0.12);
  }
  /* 蕭主旋律：選單與戰鬥同一主題，戰鬥音量略收讓打擊音突出 */
  for(var li=0;li<ch.lead.length;li++){
    var ev=ch.lead[li];
    if(ev[0]===step)
      xiao(ev[1],t,stepDur*ev[2]*0.96,battle?0.135:0.16);
  }
  /* 古箏伴奏：有休止、有重音的琶音，不是每格塞滿 */
  var tones=ch.tones,up=(bar%2===0);
  function toneAt(i){return tones[up?i%4:3-(i%4)]+(i>=4?12:0);}
  if(battle){
    var pat=[0,-1,2,3,-1,4,3,-1]; /* step -> 琶音序號，-1=休止 */
    var pi=pat[step];
    if(pi>=0){
      var accent=(step===0||step===5)?1:0.68;
      guzheng(toneAt(pi),t,(0.2+0.05*((bar+step)%3))*accent);
      if(step===0)guzheng(toneAt(pi)+7,t,0.1); /* 五度疊音 */
    }
    if(step===7&&bar%2===1){ /* 輪指裝飾：同音三連快撥 */
      var rn=toneAt(3);
      guzheng(rn,t,0.09);guzheng(rn,t+stepDur*0.33,0.11);
      guzheng(rn,t+stepDur*0.66,0.13);
    }
    if(hot&&step%2===1)guzheng(toneAt(step)+12,t+stepDur/2,0.09);
  }else{
    if(step===3)guzheng(toneAt(2),t,0.17);
    if(step===6)guzheng(toneAt(1),t,0.14);
    if(step===7&&bar%4===3)guzheng(toneAt(3),t,0.12);
  }
  /* 戰鼓：重拍 + 切分，鑼只在樂句頭；選單只有遠處一聲鼓 */
  if(battle){
    if(step===0)drumHit(t,0.52,true);
    if(step===4)drumHit(t,0.44,true);
    if(step===3)drumHit(t,0.26,false);
    if(step===6)drumHit(t,0.3,false);
    if(step===7&&bar%2===0)woodTick(t,0.1);
    if(hot){
      if(step===2)drumHit(t,0.3,false);
      if(step===5)drumHit(t,0.34,true);
      if(step===7)drumHit(t,0.24,false);
    }
  }else if(step===0&&bar%2===0){
    drumHit(t,0.15,true);
  }
}
function startMusic(){
  if(music.on||!AC||!musicGain)return;
  music.on=true;
  music.nextT=AC.currentTime+0.08;
  musicGain.gain.setTargetAtTime(0.4,AC.currentTime,0.8);
  music.timer=setInterval(function(){
    if(!AC)return;
    var target=musicBattle()?(game.phase==="fight"?112:96):66;
    while(music.nextT<AC.currentTime+0.45){
      scheduleStep(music.step,music.nextT);
      music.bpm+=(target-music.bpm)*0.05;
      music.nextT+=60/music.bpm/2;
      music.step++;
      if(music.step>=8){
        music.step=0;music.bar++;
        musicGain.gain.setTargetAtTime(musicBattle()?0.46:0.4,AC.currentTime,0.6);
      }
    }
  },90);
}

/* ================= Fighter ================= */
var ARENA_X=7.4,PLATFORM_Y=0.22;
/* ===== Per-character movesets =====
   Same actionName keys for both fighters (light1/2/3, heavy, jumpAtk,
   ult) so host snapshots stay compatible — the guest resolves the
   action through the fighter's own moveset. 青衫客 =沉穩重劍流： slower,
   heavier single hits, teal sword aura, 流星趕月 five pass-through cuts.
   緋衣客 =靈巧連段流： faster attacks/movement, multi-tick thrusts and
   spin, crimson 紅綾劍氣, 緋月連斬 seven quicker cuts, lower per-hit dmg.
   ticks:[{at,dmg,knock}] = multi-hit windows resolved in resolveAttackHit. */
var MOVES={
  qing:{
    light1:{dur:0.44,hitAt:[0.14,0.26],dmg:6,range:1.62,stun:0.30,push:2.1,qi:7,clip:"light1",angle:-0.5,stepIn:0.14,lunge:1.15,name:"蝴蝶穿花"},
    light2:{dur:0.52,hitAt:[0.16,0.30],dmg:6,range:1.62,stun:0.30,push:2.2,qi:7,clip:"light2",angle:2.4,stepIn:0.12,lunge:1.15,name:"回風拂柳"},
    light3:{dur:0.72,hitAt:[0.34,0.50],dmg:10,range:1.7,stun:0.42,push:3.9,qi:10,knock:true,clip:"light3",angle:1.35,stepIn:0.12,lunge:1.3,name:"力劈華山"},
    heavy:{dur:0.88,hitAt:[0.26,0.44],dmg:14,range:1.78,stun:0.5,push:5.6,qi:12,knock:true,clip:"heavy",angle:-0.9,stepIn:0.1,lunge:1.2,name:"旋風斬"},
    jumpAtk:{dur:0.56,hitAt:[0.14,0.34],dmg:9,range:1.6,stun:0.36,push:3.0,qi:9,clip:"jumpAtk",angle:1.1,stepIn:0,lunge:0,name:"飛燕投林"},
    ult:{dur:2.1,hitAt:[0.55,1.65],dmg:4,range:2.1,stun:0.34,push:1.2,qi:0,clip:"ult",name:"流星趕月",
      chargeAt:0.45,sheatheAt:1.62,tickDmg:4,finalDmg:9,
      ticks:[0.58,0.80,1.02,1.24,1.46],angles:[-0.6,2.2,-1.15,1.65,-0.35]}
  },
  fei:{
    light1:{dur:0.34,hitAt:[0.10,0.20],dmg:5,range:1.58,stun:0.26,push:1.7,qi:6,clip:"light2",angle:-0.9,double:true,stepIn:0.24,lunge:1.8,name:"緋燕掠影"},
    light2:{dur:0.44,hitAt:[0.12,0.34],dmg:4,range:1.66,stun:0.28,push:1.9,qi:7,clip:"light1",angle:2.6,stepIn:0.18,lunge:1.7,
      ticks:[{at:0.14,dmg:4},{at:0.27,dmg:4}],name:"紅綾雙刺"},
    light3:{dur:0.60,hitAt:[0.26,0.42],dmg:9,range:1.66,stun:0.40,push:3.6,qi:10,knock:true,clip:"light3",angle:1.9,petals:true,stepIn:0.16,lunge:1.5,name:"落英繽紛"},
    heavy:{dur:0.80,hitAt:[0.18,0.58],dmg:4,range:1.9,stun:0.36,push:3.2,qi:11,clip:"heavy",angle:0.4,spin:true,stepIn:0.14,lunge:1.0,
      ticks:[{at:0.20,dmg:4},{at:0.34,dmg:4},{at:0.48,dmg:5,knock:true}],name:"緋月旋身"},
    jumpAtk:{dur:0.52,hitAt:[0.16,0.40],dmg:10,range:1.62,stun:0.40,push:3.4,qi:9,clip:"jumpAtk",angle:1.5,slam:true,stepIn:0,lunge:0,name:"緋燕墜"},
    ult:{dur:2.05,hitAt:[0.48,1.6],dmg:3,range:2.1,stun:0.30,push:1.0,qi:0,clip:"ult",name:"緋月連斬",
      chargeAt:0.40,sheatheAt:1.64,tickDmg:3,finalDmg:8,
      ticks:[0.50,0.66,0.82,0.98,1.14,1.30,1.48],angles:[-0.9,2.5,-1.4,1.9,-0.5,2.8,-0.2]}
  }
};
var ACTIONS=MOVES.qing; /* legacy alias: 青衫客 set */
var ULT_TICKS=MOVES.qing.ult.ticks;
function actionFor(f,name){
  var set=MOVES[f&&f.cfg?f.cfg.charId:"qing"]||MOVES.qing;
  return set[name]||null;
}
function makeFighter(cfg,x,facing){
  var modelRoot=new THREE.Group();
  modelRoot.position.set(x,PLATFORM_Y,0);
  modelRoot.rotation.y=facing*Math.PI/2+cfg.modelYaw;
  scene.add(modelRoot);
  var f={
    name:cfg.name,modelRoot:modelRoot,modelScene:null,mixer:null,actions:{},clipDur:{},
    currentAction:null,currentClip:"",clipKey:"",sword:null,mats:[],
    x:x,y:0,vy:0,vx:0,facing:facing,
    hp:100,qi:0,wins:0,state:"idle",t:0,action:null,actionName:"",stateSeq:0,
    hitDone:false,ultHits:0,comboStep:0,buffered:null,bufferT:0,
    blockHeld:false,blockSince:-9,invuln:0,walkPhase:0,moving:0,
    trail:makeTrail(cfg.trail),trailAlpha:0,flash:0,ai:null,
    input:{move:0,block:false,pressed:{}},
    cfg:cfg,recoil:0,stepSide:0,landT:0,landSeq:0,
    slashSpawned:false,streakT:0,ghostT:0,chargeT:0,tasselPos:0,tasselVel:0,lastTip:null,
    ghostPool:[],ghostCursor:0,dodgeAlpha:1,prevVisualState:"idle",
    ultFxStage:-1,ultSide:1,ultLastX:x,ultRing2:false
  };
  var glow=new THREE.Sprite(new THREE.SpriteMaterial({map:spriteTex,color:cfg.trail,transparent:true,
    opacity:0,depthWrite:false,blending:THREE.AdditiveBlending}));
  glow.scale.set(0.85,0.85,1);scene.add(glow);f.glow=glow;
  return f;
}
var fighters=[
  makeFighter({name:"青衫客",charId:"qing",model:"assets/fighter_qingshanke.glb",modelYaw:0,modelScale:1.1,
    modelY:-0.02,swordDir:[4,2.2,24],swordPos:[5.5,-4,4],
    speed:3.55,dodgeVx:6.2,jumpVy:6.4,hitFx:0x9ff5ea,
    trimCss:"#e8c476",tassel:0x37d6c8,trail:0x54f2e2,swordRot:[0,0,0]},-3.2,1),
  makeFighter({name:"緋衣客",charId:"fei",model:"assets/fighter_fei.glb",modelYaw:Math.PI,modelScale:1.02,
    speed:3.95,dodgeVx:6.9,jumpVy:6.9,hitFx:0xff8fa3,
    trimCss:"#ffd9de",tassel:0xff2e4d,trail:0xff3b57,swordRot:[0,0,0]},3.2,-1)
];
fighters.forEach(loadFighterModel);

var game={mode:"menu",phase:"menu",round:1,timer:60,phaseT:0,timeScale:1,hitstop:0,shake:0,slowmo:0,winner:null};
var comboState={count:0,owner:null,timer:0,dmg:0};

function setState(f,state){
  f.state=state;f.t=0;f.stateSeq++;
  if(state!=="attack"&&state!=="ult"){f.action=null;f.actionName="";}
}
function startAttack(f,actionName){
  var a=actionFor(f,actionName);
  if(!a)return;
  f.action=a;f.actionName=actionName;f.hitDone=false;f.ultHits=0;f.tickIdx=0;f.slashSpawned=false;
  setState(f,actionName==="ult"?"ult":"attack");
  f.action=a; /* setState cleared it for non-ult guard above */
  SFX.swing(actionName==="heavy"||actionName==="ult",f.cfg.charId==="fei");
  if(a.slam)f.vy=Math.min(f.vy,-7.2); /* 緋燕墜: dive straight down */
  if(actionName==="ult"){
    /* 蓄勢: step back, held breath, slow motion, camera pushes in
       (cine bars follow the ult state in the frame loop) */
    var foe=fighters[1-fighters.indexOf(f)];
    f.qi=0;f.ultFxStage=-1;f.ultRing2=false;f.ultLastX=f.x;
    f.ultSide=(f.x-foe.x)!==0?Math.sign(f.x-foe.x):f.facing;
    f.vx=-f.facing*1.1;
    SFX.ultCharge();SFX.ult();showMoveName(a.name);
    if(!reducedMotion)game.slowmo=Math.max(game.slowmo,0.42);
    spawnGroundRing(f.x,f.cfg.trail,true);
    spawnRing(f.x,PLATFORM_Y+f.y+1.1,0.3,f.cfg.trail);
    screenFlash(0.28);fovPunch=Math.max(fovPunch,2.0);bloomPulse=Math.max(bloomPulse,0.55);
    buzz(24);
  }
  if(actionName==="light3"||actionName==="heavy")showMoveName(a.name);
}
function isAirborne(f){return f.y>0.02;}
function canAct(f){
  return game.phase==="fight"&&(f.state==="idle"||f.state==="walk"||f.state==="block");
}
function tryAction(f,act){
  var foe=fighters[1-fighters.indexOf(f)];
  if(game.phase!=="fight")return;
  if(act==="light"&&isAirborne(f)&&(f.state==="jump")){
    startAttack(f,"jumpAtk");return;
  }
  if(f.state==="attack"&&act==="light"){
    /* combo buffer during recovery */
    var a=f.action;
    if(a&&f.t>a.hitAt[1]-0.05&&f.t<a.dur){
      if(f.actionName==="light1")f.buffered="light2";
      else if(f.actionName==="light2")f.buffered="light3";
      f.bufferT=0.4;
    }
    return;
  }
  if(!canAct(f))return;
  if(act==="light"){
    var li=actionFor(f,"light1");
    f.x+=f.facing*(li?li.stepIn:0.14); /* step-in (緋衣客 lunges further) */
    spawnDust(f.x,PLATFORM_Y+0.04,3,0.5,0.5);
    startAttack(f,"light1");
  }else if(act==="heavy"){
    startAttack(f,"heavy");
  }else if(act==="ult"){
    if(f.qi>=100)startAttack(f,"ult");
    else showMoveName("氣未滿");
  }else if(act==="jump"){
    if(!isAirborne(f)){f.vy=f.cfg.jumpVy||6.4;setState(f,"jump");SFX.jump();}
  }else if(act==="dodge"){
    if(!isAirborne(f)){
      /* direction decides the animation: toward the foe / move input =
         forward ground roll, away = backflip retreat. No input = back. */
      var dir=f.input.move!==0?Math.sign(f.input.move):-f.facing;
      f.vx=dir*(f.cfg.dodgeVx||6.2);f.invuln=Math.max(f.invuln,0.38);
      setState(f,"dodge");f.dodgeDir=dir;f.rollBack=dir*f.facing<0;
      SFX.dodge(f.rollBack);
    }
  }
}
function applyHit(attacker,defender,a,isUltTick){
  var now=performance.now()/1000;
  var facingFoe=(attacker.x-defender.x)*defender.facing>0;
  var blocking=defender.state==="block"&&facingFoe&&!isAirborne(defender);
  var parryWindow=blocking&&(now-defender.blockSince)<0.17;
  var hitX=(attacker.x+defender.x)/2,hitY=PLATFORM_Y+defender.y+1.25;
  if(parryWindow){
    SFX.parry();
    spawnRing(hitX,hitY,0.25,0xffe9b0);spawnRing(hitX,hitY,0.3,0xffffff);
    burst(hitX,hitY,0.25,0xffe9b0,72,4.6,3.6);spawnHitFlash(hitX,hitY,0xffe9b0,2.0);buzz(30);
    defender.qi=clamp(defender.qi+14,0,100);
    setState(defender,"parryPose");
    if(attacker.state!=="ult")setState(attacker,"stagger");
    attacker.vx=-attacker.facing*2.9;
    game.hitstop=Math.max(game.hitstop,0.18);
    if(!reducedMotion){game.shake=Math.max(game.shake,0.52);
      camKick.vx+=-attacker.facing*2.6;camKick.vy+=0.7;
      fovPunch=Math.max(fovPunch,3.2);}
    screenFlash(0.85);bloomPulse=Math.max(bloomPulse,0.9);
    if(!reducedMotion)game.slowmo=Math.max(game.slowmo,0.32);
    showMoveName("彈反！");
    return "parried";
  }
  if(blocking){
    var chip=a.dmg>=14?3:1;
    defender.hp=clamp(defender.hp-chip,0,100);
    defender.qi=clamp(defender.qi+9,0,100);
    attacker.qi=clamp(attacker.qi+3,0,100);
    defender.vx=attacker.facing*a.push*1.15;
    SFX.block();
    burst(hitX,hitY,0.25,0xbfe6ff,52,4.2,3.2);spawnHitFlash(hitX,hitY,0x9fd4ff,1.35);
    burst(hitX,hitY,0.25,0xffd76a,26,2.8,2.2);buzz(12);
    spawnRing(hitX,hitY,0.3,0x9fd4ff);
    defender.recoil=Math.max(defender.recoil,0.55);
    spawnDmg(defender,chip,"#cfd8e6");
    game.hitstop=Math.max(game.hitstop,0.07);
    if(!reducedMotion){game.shake=Math.max(game.shake,0.2);
      camKick.vx+=attacker.facing*1.1;fovPunch=Math.max(fovPunch,0.9);}
    screenFlash(0.2);
    checkKO(attacker,defender);
    return "blocked";
  }
  var dmg=a.dmg;
  defender.hp=clamp(defender.hp-dmg,0,100);
  attacker.qi=clamp(attacker.qi+a.qi,0,100);
  defender.qi=clamp(defender.qi+6,0,100);
  defender.flash=1;
  defender.recoil=Math.max(defender.recoil,clamp(dmg/7,0.8,1.9));
  SFX.hit(a.dmg>=10);
  burst(hitX,hitY,0.25,attacker.cfg.hitFx||0xffe9b0,a.dmg>=10?112:64,5.2,4.0);
  spawnHitFlash(hitX,hitY,a.dmg>=10?0xffd76a:0xfff3c4,a.dmg>=10?2.3:1.55);
  burst(hitX,hitY,0.25,0xffe9b0,a.dmg>=10?48:26,3.2,2.7);
  if(a.dmg>=10){spawnRing(hitX,hitY,0.3,0xffd76a);spawnRing(hitX,hitY,0.34,0xffffff);}
  spawnDmg(defender,dmg,a.dmg>=10?"#ff9a5c":"#ffd76a");
  buzz(a.dmg>=14?48:(a.dmg>=10?32:16));
  impactFeedback(attacker.facing,a.dmg);
  /* combo counter */
  if(comboState.owner===attacker){comboState.count++;comboState.dmg+=dmg;}
  else{comboState.owner=attacker;comboState.count=1;comboState.dmg=dmg;}
  comboState.timer=1.1;
  updateComboUI(attacker);
  if(defender.hp<=0){checkKO(attacker,defender);return "ko";}
  var knock=a.knock||(isUltTick&&attacker.action&&attacker.ultHits>=attacker.action.ticks.length);
  if(knock&&!isAirborne(defender)){
    setState(defender,"down");defender.vx=attacker.facing*a.push*1.25;
  }else{
    setState(defender,"hitstun");defender.stunDur=a.stun;
    defender.vx=attacker.facing*a.push*1.4;
    if(isAirborne(defender))defender.vy=Math.max(defender.vy,1.6);
  }
  return "hit";
}
function checkKO(attacker,defender){
  if(defender.hp>0||game.phase!=="fight")return;
  defender.hp=0;
  setState(defender,"ko");defender.vx=attacker.facing*3.4;defender.vy=2.6;
  endRound(attacker,"KO");
}
function resolveAttackHit(f,foe){
  var a=f.action;if(!a)return;
  if(f.state==="ult"){
    if(f.t<(a.chargeAt||0.45)){ /* charge: settle the back-step, hold position */
      f.vx=lerp(f.vx,0,1-Math.exp(-7*lastDt));
      return;
    }
    if(f.ultHits<a.ticks.length){
      var tick=a.ticks[f.ultHits];
      /* arrive on alternating sides of the foe: through, back, through... */
      var side=(f.ultHits%2===0)?-f.ultSide:f.ultSide;
      var targetX=clamp(foe.x+side*0.95,-ARENA_X,ARENA_X);
      if(f.t>=tick-0.17){ /* meteor dash window, then a held pose */
        var dist=targetX-f.x;
        if(Math.abs(dist)>0.02){
          f.facing=dist>0?1:-1;
          var step=Math.min(Math.abs(dist),Math.max(17,Math.abs(dist)/0.14)*lastDt);
          f.x+=Math.sign(dist)*step;
        }
      }
      if(Math.abs(foe.x-f.x)>0.05&&f.t>=tick-0.03)
        f.facing=foe.x>f.x?1:-1; /* turn back to the foe on arrival */
      if(f.t>=tick){
        f.ultHits++;
        var final=f.ultHits>=a.ticks.length;
        if(Math.abs(foe.x-f.x)<a.range&&Math.abs(foe.y-f.y)<1.5&&foe.invuln<=0&&
           foe.state!=="down"&&foe.state!=="ko"){
          var tickAction={dmg:final?(a.finalDmg||9):(a.tickDmg||4),stun:final?0.5:a.stun,
            push:final?5.4:a.push,qi:0,knock:final,name:a.name};
          var res=applyHit(f,foe,tickAction,final);
          if(final&&res==="hit"){
            game.hitstop=Math.max(game.hitstop,0.22);
            if(!reducedMotion){game.shake=Math.max(game.shake,0.78);
              camKick.vx+=f.facing*3.8;camKick.vy+=0.9;}
            if(!reducedMotion)game.slowmo=Math.max(game.slowmo,0.5);
          }
        }else{
          SFX.swing(false); /* cut through empty air */
        }
      }
    }else{
      f.vx=lerp(f.vx,0,1-Math.exp(-8*lastDt)); /* sheathe freeze */
      if(Math.abs(foe.x-f.x)>0.05)f.facing=foe.x>f.x?1:-1;
    }
    return;
  }
  if(a.ticks&&a.ticks.length&&typeof a.ticks[0]==="object"){
    /* multi-hit move （紅綾雙刺 / 緋月旋身）: each tick checks range anew */
    f.tickIdx=f.tickIdx||0;
    while(f.tickIdx<a.ticks.length&&f.t>=a.ticks[f.tickIdx].at){
      var tk=a.ticks[f.tickIdx++];
      var tdx=(foe.x-f.x)*f.facing;
      if(tdx>-0.3&&tdx<a.range&&Math.abs(foe.y-f.y)<1.35&&foe.invuln<=0&&
         foe.state!=="down"&&foe.state!=="getup"&&foe.state!=="ko"){
        applyHit(f,foe,{dmg:tk.dmg,stun:a.stun,push:a.push,qi:a.qi,
          knock:!!tk.knock,name:a.name},false);
        if(f.state!=="attack")return; /* parried mid-move */
      }else SFX.swing(false,f.cfg.charId==="fei");
    }
    return;
  }
  if(f.hitDone)return;
  if(f.t<a.hitAt[0]||f.t>a.hitAt[1])return;
  var dx=(foe.x-f.x)*f.facing;
  if(dx>-0.25&&dx<a.range&&Math.abs(foe.y-f.y)<1.35&&foe.invuln<=0&&
     foe.state!=="down"&&foe.state!=="getup"&&foe.state!=="ko"){
    f.hitDone=true;
    applyHit(f,foe,a,false);
  }
}

/* ================= AI ================= */
function makeAI(f){
  return {thinkT:0,move:0,block:false,plan:"approach",planT:0,reactCd:0};
}
function updateAI(f,foe,dt){
  var ai=f.ai;if(!ai)return;
  ai.thinkT-=dt;ai.planT-=dt;ai.reactCd-=dt;
  f.input.move=ai.move;f.input.block=ai.block;
  if(game.phase!=="fight"){ai.move=0;ai.block=false;return;}
  var dist=Math.abs(foe.x-f.x),dirTo=Math.sign(foe.x-f.x)||1;
  /* reactive block / dodge vs incoming attack */
  if((foe.state==="attack"||foe.state==="ult")&&dist<2.3&&ai.reactCd<=0&&canAct(f)){
    var r=Math.random();
    if(foe.state==="ult"&&r<0.55){f.input.pressed.dodge=true;ai.reactCd=0.8;return;}
    if(r<0.52){ai.block=true;ai.plan="block";ai.planT=rand(0.3,0.55);ai.reactCd=0.55;return;}
    if(r<0.66){f.input.pressed.dodge=true;ai.reactCd=0.8;return;}
    ai.reactCd=0.35;
  }
  if(ai.thinkT>0)return;
  ai.thinkT=rand(0.13,0.26);
  if(!canAct(f)&&f.state!=="attack"){ai.move=0;return;}
  /* combo continuation （緋衣客連段流：幾乎必接） */
  if(f.state==="attack"){
    if(Math.random()<(f.cfg.charId==="fei"?0.85:0.78))f.input.pressed.light=true;
    return;
  }
  ai.block=false;
  if(f.qi>=100&&dist<3.4&&Math.random()<0.8){f.input.pressed.ult=true;ai.move=0;return;}
  if(foe.state==="down"||foe.state==="getup"){
    ai.move=dist>1.5?dirTo:0;
    if(dist<=1.5&&foe.state==="getup"&&Math.random()<0.5)f.input.pressed.heavy=true;
    return;
  }
  if(dist>2.6){
    var r2=Math.random();
    if(r2<0.12){f.input.pressed.jump=true;ai.move=dirTo;ai.plan="jumpin";ai.planT=0.5;}
    else ai.move=dirTo;
  }else if(dist>1.55){
    var r3=Math.random();
    if(r3<0.62)ai.move=dirTo;
    else if(r3<0.74){f.input.pressed.jump=true;ai.move=dirTo;ai.plan="jumpin";ai.planT=0.5;}
    else if(r3<0.84){ai.block=true;ai.plan="block";ai.planT=rand(0.25,0.5);}
    else ai.move=-dirTo;
  }else{
    var r4=Math.random();
    ai.move=0;
    if(r4<(f.cfg.charId==="fei"?0.62:0.58))f.input.pressed.light=true;
    else if(r4<0.80)f.input.pressed.heavy=true;
    else if(r4<0.82){ai.block=true;ai.plan="block";ai.planT=rand(0.3,0.6);}
    else if(r4<0.9){f.input.pressed.dodge=true;}
    else ai.move=-dirTo;
  }
  if(ai.plan==="jumpin"&&isAirborne(f)&&dist<1.9){
    f.input.pressed.light=true;ai.plan="approach";
  }
  if(ai.plan==="block"&&ai.planT<=0)ai.block=false;
  f.input.move=ai.move;f.input.block=ai.block;
}

/* ================= HUD helpers ================= */
var $=function(id){return document.getElementById(id);};
var bannerTimer=null;
function showBanner(main,sub,hold){
  var b=$("banner");b.classList.remove("show");
  $("bannerMain").textContent=main;$("bannerSub").textContent=sub||"";
  void b.offsetWidth;b.classList.add("show");
  clearTimeout(bannerTimer);
  bannerTimer=setTimeout(function(){b.classList.remove("show");},hold||1400);
}
function showMoveName(txt){
  var el=$("moveName");el.textContent=txt;
  el.classList.remove("pop");void el.offsetWidth;el.classList.add("pop");
}
function updateComboUI(owner){
  var el=$("combo");
  if(comboState.count>=2){
    $("comboN").textContent=comboState.count;
    $("comboDmg").textContent=comboState.dmg>0?("傷害 "+comboState.dmg):"";
    el.classList.remove("pop");void el.offsetWidth;el.classList.add("pop");
    el.style.opacity="1";
    if(owner===fighters[0]){el.style.left="4%";el.style.right="auto";el.style.textAlign="left";}
    else{el.style.right="4%";el.style.left="auto";el.style.textAlign="right";}
  }else el.style.opacity="0";
}
var dmgPool=[];
function spawnDmg(defender,amount,color){
  var el=document.createElement("div");el.className="dmg";el.textContent="-"+amount;el.style.color=color;
  el.style.fontSize=Math.round(clamp(27+amount*2.3,32,60))+"px";
  document.body.appendChild(el);
  var v=new THREE.Vector3(defender.x,PLATFORM_Y+defender.y+1.95,0).project(camera);
  var sx=(v.x*0.5+0.5)*window.innerWidth,sy=(-v.y*0.5+0.5)*window.innerHeight;
  dmgPool.push({el:el,x:sx+rand(-18,18),y:sy,t:0,vx:rand(-34,34),vy:-120});
}
function updateDmg(dt){
  for(var i=dmgPool.length-1;i>=0;i--){
    var d=dmgPool[i];d.t+=dt;
    d.vy=(d.vy||-120)+260*dt; /* 先彈起再緩落 */
    d.y+=d.vy*dt;d.x+=(d.vx||0)*dt;
    d.el.style.left=d.x+"px";d.el.style.top=d.y+"px";
    d.el.style.opacity=String(clamp(1.25-d.t*1.45,0,1));
    if(d.t>0.95){d.el.remove();dmgPool.splice(i,1);}
  }
}
function updateHUD(){
  for(var i=0;i<2;i++){
    var f=fighters[i],n=i+1;
    $("hp"+n).style.width=clamp(f.hp,0,100)+"%";
    $("ghost"+n).style.width=clamp(f.hp,0,100)+"%";
    var q=$("qi"+n);q.style.width=clamp(f.qi,0,100)+"%";
    q.classList.toggle("qifull",f.qi>=100);
    $("pip"+n+"0").classList.toggle("on",f.wins>=1);
    $("pip"+n+"1").classList.toggle("on",f.wins>=2);
  }
  $("timer").firstChild.textContent=String(Math.max(0,Math.ceil(game.timer)));
  var localF=fighters[game.mode==="net-guest"?1:0];
  var ultBtn=document.querySelector('.skillBtn[data-t="ult"]');
  if(ultBtn){
    ultBtn.style.setProperty("--qi",clamp(localF.qi,0,100)+"%");
    ultBtn.classList.toggle("ready",localF.qi>=100);
  }
  var cooling=localF.state==="attack"||localF.state==="ult";
  var cdPct=0;
  if(cooling&&localF.action&&localF.action.dur>0)
    cdPct=clamp((localF.action.dur-localF.t)/localF.action.dur,0,1)*100;
  ["light","heavy","dodge","jump","block"].forEach(function(act){
    var b=document.querySelector('.skillBtn[data-t="'+act+'"]');
    if(!b)return;
    var cd=(act==="light"||act==="heavy")&&cooling;
    b.classList.toggle("cooling",!!cd);
    b.style.setProperty("--cd",(cd?cdPct:0)+"%");
  });
}

/* ================= Round flow ================= */
function resetFighter(f,x,facing){
  f.x=x;f.y=0;f.vx=0;f.vy=0;f.facing=facing;f.hp=100;f.qi=0;
  f.state="idle";f.t=0;f.action=null;f.actionName="";f.buffered=null;f.invuln=0;f.flash=0;
  f.stateSeq++;f.landT=0;f.recoil=0;f.trailAlpha=0;f.lastTip=null;f.ultFxStage=-1;
  f.modelRoot.position.set(x,PLATFORM_Y,0);
  f.modelRoot.rotation.set(0,facing*Math.PI/2+f.cfg.modelYaw,0);
  f.trail.hist.length=0;
  f.clipKey="";
  playClip(f,"idle",{fade:0.05,loop:true,restart:true});
}
function startRound(){
  resetFighter(fighters[0],-3.2,1);
  resetFighter(fighters[1],3.2,-1);
  game.timer=60;game.phase="intro";game.phaseT=0;game.winner=null;
  comboState.count=0;comboState.owner=null;updateComboUI(null);
  var names=["第一回合","第二回合","第三回合"];
  showBanner(names[Math.min(game.round-1,2)],"先贏兩回合",1150);
  SFX.round();updateHUD();
}
function startMatch(mode){
  ensureAudio();
  game.mode=mode;game.round=1;
  game.matchDeaths=[0,0];game.boardRecorded=false;
  if(mode==="net-host")setFighterNames(net.myNick||"青衫客",net.peerNick||"緋衣客");
  else if(mode==="net-guest")setFighterNames(net.peerNick||"青衫客",net.myNick||"緋衣客");
  else setFighterNames(currentNick("青衫客"),"緋衣客"); /* single player: your nickname is P1 */
  fighters[0].wins=0;fighters[1].wins=0;
  fighters[1].ai=(mode==="ai")?makeAI(fighters[1]):null;
  if(mode==="net-host"){$("who1").textContent="你・房主";$("who2").textContent="對手";}
  else if(mode==="net-guest"){$("who1").textContent="對手・房主";$("who2").textContent="你";}
  else{$("who1").textContent=fighters[0].name==="青衫客"?"P1":"P1・青衫客";$("who2").textContent="AI";}
  $("menu").classList.add("hidden");
  $("endScreen").classList.add("hidden");
  if(mode==="net-guest"){
    /* host drives rounds via snapshots; wait for first snapshot */
    resetFighter(fighters[0],-3.2,1);
    resetFighter(fighters[1],3.2,-1);
    game.phase="netwait";game.phaseT=0;game.timer=60;
    net.snaps.length=0;net.pred=null;net.predX=3.2;net.prevPhase="netwait";
    net.prevHp=[100,100];net.prevState=["idle","idle"];net.prevAction=["",""];
    updateHUD();
  }else{
    startRound();
  }
}
function endRound(winner,reason){
  if(game.phase!=="fight")return;
  game.phase="roundEnd";game.phaseT=0;game.winner=winner;
  if(winner)winner.wins++;
  if(reason==="KO"&&winner&&game.matchDeaths)
    game.matchDeaths[1-fighters.indexOf(winner)]++;
  if(reason==="KO"){
    showBanner("K.O.",winner?winner.name+" 拿下此回合":"",2100);
    SFX.ko();
    if(!reducedMotion)game.slowmo=Math.max(game.slowmo,1.15);
    if(!reducedMotion){game.shake=Math.max(game.shake,0.85);
      camKick.vx+=(winner?winner.facing:1)*3.6;camKick.vy+=1.0;
      fovPunch=Math.max(fovPunch,3.8);}
    screenFlash(0.8);
  }else if(reason==="draw"){
    showBanner("平手","此回合重賽",1900);
  }else{
    showBanner("時間到",winner?winner.name+" 血量占優":"",1900);
  }
  updateHUD();
}
function finishRoundEnd(){
  if(game.winner&&game.winner.wins>=2){
    game.phase="matchEnd";game.phaseT=0;
    recordMatchResult(fighters.indexOf(game.winner));
    if(game.winner.state!=="ko")setState(game.winner,"win");
    $("endTitle").textContent=game.winner.name+" 勝";
    $("endTitle").style.color=game.winner===fighters[0]?"#37d6c8":"#ff7a4d";
    $("endSub").textContent="劍收鞘中，江湖再會";
    setTimeout(function(){$("endScreen").classList.remove("hidden");},900);
  }else{
    if(game.winner)game.round++;
    startRound();
  }
}



/* ================= 生死榜 leaderboard =================
   Records every finished match: player nickname, character
   （青衫客/緋衣客）, wins / losses / deaths (KO rounds lost) and win rate,
   plus per-character totals. Stored on this device (same storage chain
   as nickname/room: localStorage -> sessionStorage -> memory) and shown
   in the menu 生死榜 panel.

   本機版生死榜（使用者已選定）：戰績只存在這台裝置，不向任何
   伺服器回報。開啟面板時會讀取網站靜態檔 leaderboard.json
   （或 assets/leaderboard.json）合併顯示，純讀取、不送出資料。 */
var BOARD_KEY="shuangjian.board.v1";
var BOARD_GET_URLS=["leaderboard.json","assets/leaderboard.json"];
var boardRemote=null; /* merged remote payload, if the GET succeeded */
function emptyBoard(){
  return {version:1,updated:null,
    chars:{qing:{wins:0,losses:0,deaths:0},fei:{wins:0,losses:0,deaths:0}},
    players:{}};
}
function loadBoard(){
  try{
    var raw=getRoomBackend().store.getItem(BOARD_KEY);
    if(!raw)return emptyBoard();
    var b=JSON.parse(raw);
    if(!b||typeof b!=="object")return emptyBoard();
    var e=emptyBoard();
    if(b.chars)for(var k in e.chars)if(b.chars[k])
      e.chars[k]={wins:+b.chars[k].wins||0,losses:+b.chars[k].losses||0,deaths:+b.chars[k].deaths||0};
    if(b.players&&typeof b.players==="object")e.players=b.players;
    e.updated=b.updated||null;
    return e;
  }catch(err){return emptyBoard();}
}
function saveBoard(b){
  try{getRoomBackend().store.setItem(BOARD_KEY,JSON.stringify(b));}catch(err){}
}
function boardWinRate(w,l){return (w+l)>0?Math.round(w/(w+l)*100):0;}
function recordMatchResult(winnerIdx){
  if(game.boardRecorded||winnerIdx<0)return;
  game.boardRecorded=true;
  var b=loadBoard();
  var entries=[];
  for(var i=0;i<2;i++){
    var f=fighters[i],charId=f.cfg.charId;
    var nick=f.name;
    if(game.mode==="ai"&&i===1)nick="緋衣客・AI";
    var won=i===winnerIdx;
    var deaths=(game.matchDeaths&&game.matchDeaths[i])||0;
    var key=nick+"|"+charId;
    var pl=b.players[key]||{nick:nick,char:charId,wins:0,losses:0,deaths:0,matches:0};
    pl.nick=nick;pl.char=charId;pl.matches=(+pl.matches||0)+1;
    if(won)pl.wins=(+pl.wins||0)+1;else pl.losses=(+pl.losses||0)+1;
    pl.deaths=(+pl.deaths||0)+deaths;
    pl.updated=new Date().toISOString();
    b.players[key]=pl;
    var ch=b.chars[charId];
    if(won)ch.wins++;else ch.losses++;
    ch.deaths+=deaths;
    entries.push({nick:nick,char:charId,won:won,deaths:deaths});
  }
  b.updated=new Date().toISOString();
  saveBoard(b);
  renderBoard();
}
function fetchRemoteBoard(){
  if(!window.fetch)return;
  var tryUrl=function(idx){
    if(idx>=BOARD_GET_URLS.length)return;
    fetch(BOARD_GET_URLS[idx],{cache:"no-store"}).then(function(r){
      if(!r.ok)throw new Error("http "+r.status);
      return r.json();
    }).then(function(data){
      if(data&&(data.players||data.chars)){boardRemote=data;renderBoard();}
    }).catch(function(){tryUrl(idx+1);});
  };
  tryUrl(0);
}
function boardRows(){
  /* merge local + remote (remote entries tagged 全域， local 本機） */
  var rows=[],seen={};
  var push=function(pl,src){
    if(!pl||!pl.nick)return;
    var charId=pl.char==="fei"?"fei":"qing";
    var key=pl.nick+"|"+charId+"|"+src;
    if(seen[key])return;seen[key]=1;
    rows.push({nick:String(pl.nick),char:charId,src:src,
      wins:+pl.wins||0,losses:+pl.losses||0,deaths:+pl.deaths||0});
  };
  var local=loadBoard();
  for(var k in local.players)push(local.players[k],"本機");
  if(boardRemote&&boardRemote.players){
    var rp=boardRemote.players;
    if(Array.isArray(rp))rp.forEach(function(pl){push(pl,"全域");});
    else for(var rk in rp)push(rp[rk],"全域");
  }
  rows.sort(function(a,b2){
    return b2.wins-a.wins||
      boardWinRate(b2.wins,b2.losses)-boardWinRate(a.wins,a.losses)||
      a.deaths-b2.deaths;
  });
  return {rows:rows,local:local};
}
function renderBoard(){
  var charsEl=$("boardChars"),bodyEl=$("boardBody");
  if(!charsEl||!bodyEl)return;
  var data=boardRows(),local=data.local;
  var charCard=function(charId,label,cls){
    var c=local.chars[charId];
    var rc=boardRemote&&boardRemote.chars?boardRemote.chars[charId]:null;
    var extra=rc&&(rc.wins||rc.losses||rc.deaths)?
      "<br>全域 "+(+rc.wins||0)+"勝 "+(+rc.losses||0)+"敗・死亡 "+(+rc.deaths||0):"";
    return '<div class="boardChar '+cls+'"><b>'+label+'</b><span>'+
      c.wins+" 勝 "+c.losses+" 敗・勝率 "+boardWinRate(c.wins,c.losses)+"%<br>死亡 "+c.deaths+" 次"+extra+
      "</span></div>";
  };
  charsEl.innerHTML=charCard("qing","青衫客","qing")+charCard("fei","緋衣客","fei");
  if(!data.rows.length){
    bodyEl.innerHTML='<div class="boardEmpty">尚無戰績——打完一場（先贏兩回合）就會登上生死榜。</div>';
    return;
  }
  var html='<table class="boardTable"><thead><tr><th>排名</th><th>暱稱</th><th>角色</th>'+
    "<th>勝</th><th>敗</th><th>死亡</th><th>勝率</th><th>來源</th></tr></thead><tbody>";
  data.rows.slice(0,20).forEach(function(r,i){
    html+="<tr><td>"+(i+1)+'</td><td class="nick">'+escHtml(r.nick)+"</td>"+
      '<td class="'+(r.char==="fei"?"cFei":"cQing")+'">'+(r.char==="fei"?"緋衣客":"青衫客")+"</td>"+
      "<td>"+r.wins+"</td><td>"+r.losses+"</td><td>"+r.deaths+"</td>"+
      "<td>"+boardWinRate(r.wins,r.losses)+'%</td><td class="src">'+r.src+"</td></tr>";
  });
  bodyEl.innerHTML=html+"</tbody></table>";
}
function toggleBoard(open){
  var panel=$("boardPanel");
  if(!panel)return;
  var willOpen=open==null?!panel.classList.contains("open"):open;
  panel.classList.toggle("open",willOpen);
  if(willOpen){renderBoard();fetchRemoteBoard();
    if(panel.scrollIntoView)panel.scrollIntoView({block:"nearest",behavior:"smooth"});}
}

/* ================= Online versus (WebRTC P2P via PeerJS) =================
   Host-authoritative: host simulates both fighters, streams snapshots
   at ~30Hz; guest sends inputs, interpolates snapshots and predicts
   its own movement/attacks locally for responsiveness. */
var net={
  role:null,peer:null,conn:null,code:"",connected:false,paused:false,
  remoteMove:0,remoteBlock:false,snaps:[],pred:null,predX:3.2,
  prevPhase:"",prevHp:[100,100],prevState:["idle","idle"],prevAction:["",""],
  snapT:0,inputT:0,pingT:0,rtt:0,seq:0,reconnectTries:0,reconnectTimer:null,
  createRetries:0,joinTimeout:null,lastLocalMove:0,lastLocalBlock:false,
  restoring:false,restoreAttempts:0,restoreTimer:null,hostExpiresAt:0,hostOpened:false,openTimer:null,
  transport:null,joinState:null,myNick:"",peerNick:"",
  disconnectTimer:null,disconnectDeadline:0,lastSnapAt:0,lastInputAt:0,brokerTimer:null,
  sigES:null,sigGuestES:null,sigPC:null,sigHandled:{},sigReady:false
};
/* Host-room persistence: a PeerJS room only exists while the host page is
   open, so the 6-char code (peer id "shuangjian-<code>") is remembered on
   this device for 2 hours. Re-entering the menu re-hosts the SAME code
   automatically, so the opponent can still join with the code they were
   given. While the host is away the room is paused — nobody can join
   until the host is back. Storage may be blocked inside some iframes /
   private modes: fall back localStorage -> sessionStorage -> none, and
   say so in the UI when nothing could be saved. */
var ROOM_STORE_KEY="shuangjian.hostRoom.v1";
var ROOM_TTL_MS=2*60*60*1000;
var roomBackend; /* undefined=untested, null=unavailable, {kind,store} */
function getRoomBackend(){
  if(roomBackend!==undefined)return roomBackend;
  var candidates=[["local",function(){return window.localStorage;}],
                  ["session",function(){return window.sessionStorage;}]];
  for(var i=0;i<candidates.length;i++){
    try{
      var store=candidates[i][1]();
      if(!store)continue;
      store.setItem(ROOM_STORE_KEY+".probe","1");
      store.removeItem(ROOM_STORE_KEY+".probe");
      roomBackend={kind:candidates[i][0],store:store};
      return roomBackend;
    }catch(e){}
  }
  /* Both web storages throw (sandboxed iframe without allow-same-origin,
     private mode): fall back to in-memory so save/load still work for
     this page session instead of throwing or silently losing the room. */
  var mem={};
  roomBackend={kind:"memory",store:{
    getItem:function(k){return Object.prototype.hasOwnProperty.call(mem,k)?mem[k]:null;},
    setItem:function(k,v){mem[k]=String(v);},
    removeItem:function(k){delete mem[k];}
  }};
  return roomBackend;
}
/* Nicknames: typed before hosting/joining, remembered on this device,
   exchanged in the hello/start handshake (and echoed in snapshots),
   shown above both HP bars so each player knows who is who. */
var NICK_KEY="shuangjian.nick.v1";
function sanitizeNick(s){
  var clean=String(s||"").replace(/[<>&"'`\\]/g,"")
    .replace(/[\u0000-\u001f\u007f]/g,"").trim();
  return Array.from(clean).slice(0,10).join("");
}
function escHtml(s){
  return String(s||"").replace(/&/g,"&amp;").replace(/</g,"&lt;")
    .replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}
function loadNick(){
  try{return sanitizeNick(getRoomBackend().store.getItem(NICK_KEY));}
  catch(e){return "";}
}
function saveNick(nick){
  try{getRoomBackend().store.setItem(NICK_KEY,nick);}catch(e){}
}
function currentNick(def){
  var el=$("nickInput");
  var nick=sanitizeNick(el?el.value:"")||def;
  if(el&&el.value!==nick&&sanitizeNick(el.value))el.value=nick;
  net.myNick=nick;saveNick(nick);
  return nick;
}
function applyNames(){
  $("name1").textContent=fighters[0].name;
  $("name2").textContent=fighters[1].name;
  document.title="雙劍X戰 — 連線對戰・劍術格鬥";
}
function setFighterNames(n1,n2){
  fighters[0].name=sanitizeNick(n1)||"青衫客";
  fighters[1].name=sanitizeNick(n2)||"緋衣客";
  applyNames();
}
function saveHostRoom(code,expiresAt){
  var b;
  try{b=getRoomBackend();}catch(e){return null;}
  if(!b)return null;
  try{
    b.store.setItem(ROOM_STORE_KEY,JSON.stringify({code:code,expiresAt:expiresAt}));
    return b.kind;
  }catch(e){return null;}
}
function loadHostRoom(){
  var b;
  try{b=getRoomBackend();}catch(e){return null;}
  if(!b)return null;
  try{
    var raw=b.store.getItem(ROOM_STORE_KEY);
    if(!raw)return null;
    var rec=JSON.parse(raw);
    var code=sanitizeRoomCode(rec&&rec.code);
    var expiresAt=Number(rec&&rec.expiresAt);
    if(!/^[A-Z0-9]{6}$/.test(code)||!isFinite(expiresAt)||expiresAt<=Date.now()){
      clearHostRoom();
      return null;
    }
    return {code:code,expiresAt:expiresAt,kind:b.kind};
  }catch(e){return null;}
}
function clearHostRoom(){
  var b;
  try{b=getRoomBackend();}catch(e){return;}
  if(!b)return;
  try{b.store.removeItem(ROOM_STORE_KEY);}catch(e){}
}
function fmtClock(ts){
  var d=new Date(ts);
  function p(n){return (n<10?"0":"")+n;}
  return p(d.getHours())+":"+p(d.getMinutes());
}
function updateCreateBtnLabel(){
  var btn=$("btnCreate");
  if(!btn)return;
  if(net.role==="host"&&net.hostOpened){
    btn.innerHTML="<b>開新房間</b><span>換一個新房號（舊房號失效）</span>";
  }else{
    btn.innerHTML="<b>開房間</b><span>你是青衫客（房主）</span>";
  }
}
function isNetMode(){return game.mode==="net-host"||game.mode==="net-guest";}
function netMsg(html){$("netMsg").innerHTML=html;}
function netStatus(text,ok){
  var el=$("netStatus");
  el.classList.add("show");el.classList.toggle("ok",!!ok);
  $("netStatusText").textContent=text;
}
function hideNetStatus(){$("netStatus").classList.remove("show");}
function loadPeerJS(cb){
  if(window.Peer){cb(true);return;}
  var urls=["assets/peerjs.min.js",
            "https://cdnjs.cloudflare.com/ajax/libs/peerjs/1.5.5/peerjs.min.js",
            "https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js"];
  var i=0;
  function attempt(){
    if(i>=urls.length){cb(false);return;}
    var s=document.createElement("script");
    s.src=urls[i++];
    s.onload=function(){if(window.Peer)cb(true);else attempt();};
    s.onerror=attempt;
    try{document.head.appendChild(s);}catch(e){attempt();}
  }
  /* cached blob first (instant on repeat visits); any failure falls
     through to the direct path and then the CDNs, as before */
  if(window.AssetCache){
    AssetCache.url("assets/peerjs.min.js").then(function(u){
      if(u&&u!=="assets/peerjs.min.js")urls.unshift(u);
      attempt();
    }).catch(attempt);
  }else attempt();
}
function genRoomCode(){
  var chars="ABCDEFGHJKMNPQRSTUVWXYZ23456789",code="";
  for(var i=0;i<6;i++)code+=chars[Math.floor(Math.random()*chars.length)];
  return code;
}
/* Room codes are case/space/full-width tolerant: " cmr 6qs " and the
   full-width spelling of the same code both mean CMR6QS. Host and guest
   MUST derive the identical peer id "shuangjian-<CODE>" from it. */
function sanitizeRoomCode(s){
  return String(s||"").replace(/[！-～]/g,function(c){
    return String.fromCharCode(c.charCodeAt(0)-0xFEE0);
  }).toUpperCase().replace(/[^A-Z0-9]/g,"").slice(0,6);
}
function inAppBrowserName(){
  var ua=navigator.userAgent||"";
  if(/Line\//i.test(ua))return "LINE";
  if(/FBAN|FBAV|FB_IAB/i.test(ua))return "Facebook";
  if(/Instagram/i.test(ua))return "Instagram";
  if(/MicroMessenger/i.test(ua))return "微信";
  if(/KAKAOTALK/i.test(ua))return "KakaoTalk";
  return "";
}
function inAppHint(){
  var name=inAppBrowserName();
  return name?("你正在 "+name+" 內建瀏覽器開啟，請點右上角選單改用 Safari／Chrome 開啟再加入。"):"";
}
function showInAppWarn(){
  var hint=inAppHint(),el=$("inAppWarn");
  if(!el)return;
  el.textContent=hint?("⚠️ "+hint):"";
  el.style.display=hint?"block":"none";
}
/* ICE: several STUN servers plus the PeerJS cloud TURN relays (UDP and
   TCP). TURN is what lets two phones behind carrier NAT (5G) connect
   when no direct path exists; the free PeerJS relays are the only
   no-account TURN available to a static page (other free TURN services
   require an account/API key, and self-hosting needs a server). */
var ICE_SERVERS=[
  {urls:["stun:stun.l.google.com:19302","stun:stun1.l.google.com:19302",
         "stun:stun.cloudflare.com:3478","stun:stun.miwifi.com:3478"]},
  {urls:["turn:eu-0.turn.peerjs.com:3478","turn:us-0.turn.peerjs.com:3478",
         "turn:eu-0.turn.peerjs.com:3478?transport=tcp",
         "turn:us-0.turn.peerjs.com:3478?transport=tcp"],
   username:"peerjs",credential:"peerjsp"}
];
function peerOpts(){
  return {debug:0,config:{iceServers:ICE_SERVERS,sdpSemantics:"unified-plan"}};
}
/* Guests get an explicit peer id too. Without one PeerJS first fetches
   an id over HTTPS from the broker — one extra request that a blocked
   environment (public share page CSP, in-app browser) can kill before
   the WebSocket even starts, which is exactly how joining used to fail
   while hosting (explicit id) worked. */
function guestPeerId(){
  var chars="abcdefghjkmnpqrstuvwxyz23456789",s="";
  for(var i=0;i<10;i++)s+=chars[Math.floor(Math.random()*chars.length)];
  return "shuangjian-g-"+s;
}
function leaveNet(silent){
  if(net.reconnectTimer){clearTimeout(net.reconnectTimer);net.reconnectTimer=null;}
  if(net.disconnectTimer){clearTimeout(net.disconnectTimer);net.disconnectTimer=null;}
  if(net.brokerTimer){clearTimeout(net.brokerTimer);net.brokerTimer=null;}
  hideNetLost();
  if(net.joinTimeout){clearTimeout(net.joinTimeout);net.joinTimeout=null;}
  if(net.restoreTimer){clearTimeout(net.restoreTimer);net.restoreTimer=null;}
  if(net.openTimer){clearTimeout(net.openTimer);net.openTimer=null;}
  if(net.joinState&&net.joinState.timer){clearTimeout(net.joinState.timer);}
  net.joinState=null;
  try{if(net.conn&&net.conn.open&&!silent)net.conn.send({type:"bye"});}catch(e){}
  try{if(net.conn)net.conn.close();}catch(e){}
  try{if(net.peer)net.peer.destroy();}catch(e){}
  try{if(net.sigES)net.sigES.close();}catch(e){}
  try{if(net.sigGuestES)net.sigGuestES.close();}catch(e){}
  try{if(net.sigPC)net.sigPC.close();}catch(e){}
  net.transport=null;
  net.sigES=null;net.sigGuestES=null;net.sigPC=null;net.sigHandled={};net.sigReady=false;
  net.role=null;net.peer=null;net.conn=null;net.connected=false;net.paused=false;
  net.peerNick="";
  net.restoring=false;net.hostOpened=false;net.hostExpiresAt=0;
  net.snaps.length=0;net.pred=null;net.remoteMove=0;net.remoteBlock=false;
  hideNetStatus();
  $("btnCopyCode").style.display="none";
  $("btnCopyInvite").style.display="none";
  $("btnCloseRoom").style.display="none";
  updateCreateBtnLabel();
}
/* Intentional close: destroy the peer AND forget the remembered code, so
   re-entering does not resurrect the room. */
function closeRoom(msgOverride){
  var code=net.code;
  clearHostRoom();
  leaveNet();
  net.code="";
  $("btnCreate").disabled=false;$("btnJoin").disabled=false;
  netMsg(msgOverride||("房間"+(code?" "+code:"")+" 已關閉，房號紀錄已清除，重新進入不會再自動開房。需要時點「開房間」重新開一間。"));
}
/* Short plain-language failure messages: what happened and the one
   thing to try next. No channel/broker jargon in front of the player. */
function peerErrorText(err){
  var t=err&&err.type?err.type:"";
  if(t==="peer-unavailable")
    return "找不到這個房間：請確認房主還在等待畫面、房號正確，再試一次。";
  if(t==="unavailable-id")
    return "這個房號暫時被占用，稍等幾秒再試。";
  if(t==="browser-incompatible"||t==="webrtc")
    return "這個瀏覽器不支援連線對戰，請改用 Safari／Chrome 開啟。"+inAppHint();
  return "連不上：這個開啟方式或網路擋下了連線。請改從 Muse 內開啟遊戲，或換個網路再試一次。"+inAppHint();
}
function isBrokerError(err){
  var t=err&&err.type?err.type:"";
  return t==="network"||t==="server-error"||t==="socket-error"||
         t==="socket-closed"||t==="ssl-unavailable";
}
/* Room is open and waiting: show the code + copy/close buttons. Used
   both when the broker registered the room and when only the automatic
   HTTPS fallback channel is listening — same screen either way. */
function showRoomOpen(restoring){
  var savedKind=saveHostRoom(net.code,net.hostExpiresAt);
  $("btnCreate").disabled=false;$("btnJoin").disabled=false;
  var note=savedKind==="local"
    ?"房號已記在這台裝置（有效至 "+fmtClock(net.hostExpiresAt)+"），離開再回來會自動用同一房號重新開房等對手。"
    :"請保持這個畫面開啟等對手加入，不要先離開。";
  netMsg((restoring?"房間還在，等待對手加入：":"「"+escHtml(net.myNick||"青衫客")+"」的房間已開好，把房號傳給朋友：")+
    '<span class="code">'+net.code+'</span>朋友開啟遊戲點「連線對戰」，輸入房號按「加入」就自動開戰。'+note);
  $("btnCopyCode").style.display="block";
  $("btnCopyCode").textContent="複製房號 "+net.code;
  $("btnCopyInvite").style.display="block";
  $("btnCopyInvite").textContent="複製邀請文字（含房號與玩法）";
  $("btnCloseRoom").style.display="block";
  updateCreateBtnLabel();
  netStatus("房號 "+net.code+"・「"+(net.myNick||"青衫客")+"」等待對手加入…",false);
}
function createRoom(){
  ensureAudio();
  net.myNick=currentNick("青衫客");net.peerNick="";
  setFighterNames(net.myNick,"緋衣客");
  if(net.joinState&&net.joinState.timer)clearTimeout(net.joinState.timer);
  net.joinState=null;
  $("btnCreate").disabled=true;$("btnJoin").disabled=true;
  netMsg("正在建立房間…");
  loadPeerJS(function(ok){
    if(!ok){
      /* Broker library unreachable: host on the automatic fallback
         channel alone — the player still just shares the room code. */
      leaveNet(true);
      net.role="host";net.code=genRoomCode();net.createRetries=0;
      net.restoring=false;net.hostExpiresAt=Date.now()+ROOM_TTL_MS;
      net.hostOpened=true;
      showRoomOpen(false);
      startFallbackSig();
      return;
    }
    leaveNet(true);
    net.role="host";net.code=genRoomCode();net.createRetries=0;
    net.restoring=false;net.hostExpiresAt=Date.now()+ROOM_TTL_MS;
    openHostPeer(false);
  });
}
/* Re-host the remembered room (same code) when re-entering the menu. */
function maybeRestoreHostRoom(){
  if(net.role||net.peer||net.connected)return false;
  var saved=loadHostRoom();
  if(!saved)return false;
  $("netPanel").classList.add("open");
  net.role="host";net.code=saved.code;net.hostExpiresAt=saved.expiresAt;
  net.restoring=true;net.restoreAttempts=0;net.createRetries=0;
  net.myNick=currentNick("青衫客");net.peerNick="";
  setFighterNames(net.myNick,"緋衣客");
  $("btnCreate").disabled=true;$("btnJoin").disabled=true;
  $("btnCloseRoom").style.display="block";
  netMsg("找到你之前開的房間 <b>"+saved.code+"</b>，正在用同一房號重新開房…");
  netStatus("房號 "+saved.code+"・重新開房中…",false);
  var panel=$("netPanel");
  if(panel.scrollIntoView)panel.scrollIntoView({block:"nearest",behavior:"smooth"});
  loadPeerJS(function(ok){
    if(!net.restoring||net.role!=="host")return; /* cancelled meanwhile */
    if(!ok){
      /* Broker library unreachable: re-host the same code on the
         automatic fallback channel alone. */
      net.restoring=false;net.hostOpened=true;
      showRoomOpen(true);
      startFallbackSig();
      return;
    }
    openHostPeer(true);
  });
  return true;
}
function openHostPeer(restoring){
  var peer;
  try{peer=new Peer("shuangjian-"+net.code,peerOpts());}
  catch(e){
    /* Broker blocked in this environment: listen on the automatic
       fallback channel only; same room-code screen for the player. */
    net.peer=null;net.hostOpened=true;net.restoring=false;
    if(!net.hostExpiresAt)net.hostExpiresAt=Date.now()+ROOM_TTL_MS;
    showRoomOpen(restoring);
    startFallbackSig();
    return;
  }
  net.peer=peer;
  var opened=false;
  if(net.openTimer)clearTimeout(net.openTimer);
  net.openTimer=setTimeout(function(){
    net.openTimer=null;
    if(opened||net.peer!==peer)return;
    try{peer.destroy();}catch(e){}
    net.peer=null;net.hostOpened=false;
    $("btnCreate").disabled=false;$("btnJoin").disabled=false;
    if(restoring){
      $("btnCloseRoom").style.display="block";
      netMsg('<span class="err">房間 '+net.code+' 恢復逾時，連不上。</span>房號紀錄還在（有效至 '+fmtClock(net.hostExpiresAt)+'），重新整理頁面會再自動恢復；也可以點「開房間」開新房，或點下方「關閉房間」清除紀錄。');
      netStatus("房號 "+net.code+"・恢復逾時",false);
    }else{
      net.hostOpened=true;
      showRoomOpen(false);
    }
    startFallbackSig();
  },15000);
  peer.on("open",function(){
    if(net.peer!==peer)return;
    opened=true;
    if(net.brokerTimer){clearTimeout(net.brokerTimer);net.brokerTimer=null;}
    if(net.openTimer){clearTimeout(net.openTimer);net.openTimer=null;}
    net.hostOpened=true;net.restoring=false;
    if(!net.hostExpiresAt)net.hostExpiresAt=Date.now()+ROOM_TTL_MS;
    showRoomOpen(restoring);
    startFallbackSig();
  });
  peer.on("connection",function(conn){
    if(net.peer!==peer)return;
    if(net.conn&&net.conn.open&&!net.paused){try{conn.close();}catch(e){}return;}
    conn._transport="peerjs";
    setupConn(conn);
  });
  peer.on("disconnected",function(){
    if(net.peer!==peer)return;
    netStatus("連線中斷，重新連接中…",false);
    try{peer.reconnect();}catch(e){}
    /* 等待房間時 broker 斷線：15 秒接不回就回主畫面可用狀態
       （房號紀錄保留，可再開房）；對戰中 P2P 直連不受 broker 影響 */
    if(!net.connected&&!isNetMode()&&!net.brokerTimer){
      net.brokerTimer=setTimeout(function(){
        net.brokerTimer=null;
        if(net.peer===peer&&!net.connected&&!isNetMode())
          returnToMenu("房間連線中斷");
      },15000);
    }
  });
  peer.on("error",function(err){
    if(net.peer!==peer)return;
    if(err&&err.type==="unavailable-id"){
      if(restoring){
        /* The old registration may still be clearing, or another tab /
           device is hosting this code. Retry the SAME code a few times
           before giving up — never silently swap in a new code. */
        if(net.restoreAttempts<3){
          net.restoreAttempts++;
          try{peer.destroy();}catch(e){}
          net.peer=null;
          netMsg("房號 <b>"+net.code+"</b> 暫時被占用（上一段連線可能還沒釋放），幾秒後自動重試恢復（"+net.restoreAttempts+"/3）…不想等可以點下方「關閉房間」清除紀錄，再開新房。");
          netStatus("房號 "+net.code+"・恢復重試中…",false);
          net.restoreTimer=setTimeout(function(){
            net.restoreTimer=null;
            if(net.restoring&&net.role==="host"&&!net.peer)openHostPeer(true);
          },3000);
          return;
        }
        net.restoring=false;
        try{peer.destroy();}catch(e){}
        net.peer=null;
        $("btnCreate").disabled=false;$("btnJoin").disabled=false;
        $("btnCloseRoom").style.display="block";
        netMsg('<span class="err">房間 '+net.code+' 恢復失敗：這個房號目前被占用。</span>可能是同一個房間還在另一個分頁或裝置開著，或舊連線還沒釋放。房號紀錄還在（有效至 '+fmtClock(net.hostExpiresAt)+'），稍後重新整理頁面會再自動恢復；也可以點「開房間」一鍵開新房（會換新房號），或點下方「關閉房間」清除紀錄。');
        netStatus("房號 "+net.code+"・恢復失敗（被占用）",false);
        return;
      }
      if(net.createRetries<3){
        net.createRetries++;net.code=genRoomCode();
        try{peer.destroy();}catch(e){}
        openHostPeer(false);return;
      }
    }
    $("btnCreate").disabled=false;$("btnJoin").disabled=false;
    if(!net.connected){
      if(restoring&&!opened){
        /* keep restoring=true: the peer may still open on its own, and
           the open-timer / close button / create button all cancel it */
        $("btnCloseRoom").style.display="block";
        netMsg('<span class="err">房間 '+net.code+' 恢復失敗，連不上。</span>房號紀錄還在（有效至 '+fmtClock(net.hostExpiresAt)+'），重新整理頁面會再自動恢復；也可以點「開房間」開新房，或點下方「關閉房間」清除紀錄。');
        netStatus("房號 "+net.code+"・恢復失敗",false);
      }else if(!opened){
        /* Broker unreachable from here: the automatic fallback channel
           may still let the guest join by the same room code. */
        net.hostOpened=true;
        showRoomOpen(false);
      }
      startFallbackSig();
    }
  });
}
/* Expire a remembered room after 2 hours. A match in progress is never
   interrupted — only the record is dropped so it won't resurrect later. */
setInterval(function(){
  if(net.role!=="host"||!net.hostExpiresAt||Date.now()<=net.hostExpiresAt)return;
  if(net.connected||isNetMode()){
    clearHostRoom();
    net.hostExpiresAt=0;
    return;
  }
  var code=net.code;
  closeRoom("房間 "+code+" 已超過 2 小時有效期，已自動關閉並清除紀錄。需要再玩點「開房間」重新開一間。");
},30000);
/* Join state machine (invisible to the player): broker channel first,
   automatic HTTPS fallback channel second, retries per stage. The
   player only ever types the 6-char room code and taps 加入. */
function joinRoom(codeRaw){
  ensureAudio();
  net.myNick=currentNick("緋衣客");net.peerNick="";
  setFighterNames("青衫客",net.myNick);
  var code=sanitizeRoomCode(codeRaw);
  if(code.length!==6){
    netMsg('<span class="err">房號是 6 碼，請輸入朋友給你的完整房號。</span>');
    return;
  }
  leaveNet(true);
  net.role="guest";net.code=code;net.reconnectTries=0;net.transport=null;
  net.joinState={code:code,peerTries:0,idTries:0,unavailTries:0,p2pTries:0,
                 done:false,token:0,timer:null,stage:""};
  $("btnCreate").disabled=true;$("btnJoin").disabled=true;
  netMsg("正在連入房間 "+code+"…");
  netStatus("加入房間 "+code+" 中…",false);
  loadPeerJS(function(ok){
    if(!net.joinState||net.joinState.done)return;
    if(!ok){joinFinalFail("load");return;}
    attemptPeerJoin();
  });
}
function cleanupAttemptPeer(){
  try{if(net.conn)net.conn.close();}catch(e){}
  try{if(net.peer)net.peer.destroy();}catch(e){}
  net.conn=null;net.peer=null;
}
function attemptPeerJoin(){
  var st=net.joinState;
  if(!st||st.done||net.role!=="guest")return;
  st.peerTries++;st.stage="broker";
  var token=++st.token;
  cleanupAttemptPeer();
  var peer;
  try{peer=new Peer(guestPeerId(),peerOpts());}
  catch(e){joinFailed("broker",token);return;}
  net.peer=peer;
  if(st.timer)clearTimeout(st.timer);
  st.timer=setTimeout(function(){
    if(net.joinState===st&&st.token===token&&!st.done&&st.stage==="broker")
      joinFailed("broker",token);
  },9000);
  peer.on("open",function(){
    if(net.joinState!==st||st.token!==token||st.done)return;
    if(st.timer){clearTimeout(st.timer);st.timer=null;}
    st.stage="p2p";
    netMsg("連線中…");
    var conn;
    try{conn=peer.connect("shuangjian-"+st.code,{reliable:true});}
    catch(e){joinFailed("p2p",token);return;}
    conn._transport="peerjs";conn._joinToken=token;
    setupConn(conn);
    st.timer=setTimeout(function(){
      if(net.joinState===st&&st.token===token&&!st.done&&!net.connected)
        joinFailed("p2p",token);
    },14000);
  });
  peer.on("disconnected",function(){
    if(net.peer!==peer)return;
    if(!net.connected)netStatus("連線中斷，重新連接中…",false);
    try{peer.reconnect();}catch(e){}
  });
  peer.on("error",function(err){
    if(net.joinState!==st||st.token!==token||st.done||net.connected)return;
    var t=err&&err.type?err.type:"";
    if(t==="unavailable-id"&&st.idTries<3){
      st.idTries++;st.peerTries--;attemptPeerJoin();return;
    }
    if(t==="peer-unavailable")joinFailed("unavailable",token);
    else if(t==="browser-incompatible")joinFinalFail("incompatible");
    else if(t==="webrtc")joinFailed("p2p",token);
    else joinFailed("broker",token);
  });
}
function joinFailed(kind,token){
  var st=net.joinState;
  if(!st||st.done||st.token!==token)return;
  st.token++; /* invalidate this attempt's late events */
  if(st.timer){clearTimeout(st.timer);st.timer=null;}
  cleanupAttemptPeer();
  function retry(delay,msg){
    netMsg(msg);
    st.timer=setTimeout(function(){
      if(net.joinState===st&&!st.done)attemptPeerJoin();
    },delay);
  }
  if(kind==="broker"&&st.peerTries<2){
    retry(1200,"連線中…自動重試中");
    return;
  }
  if(kind==="unavailable"&&st.unavailTries<2){
    st.unavailTries++;
    retry(2500,"暫時找不到房間 "+st.code+"，自動重試中…");
    return;
  }
  if(kind==="p2p"&&st.p2pTries<1){
    st.p2pTries++;
    retry(1000,"連線中…換一條路徑自動重試");
    return;
  }
  joinFinalFail(kind);
}
function joinFinalFail(kind){
  var st=net.joinState;
  /* Before giving up on the room code, try the HTTPS fallback
     signaling channel once: if this environment blocks the broker
     WebSocket but allows HTTPS, the same room code still joins. */
  if(st&&!st.done&&!st.sigTried&&
     (kind==="broker"||kind==="unavailable"||kind==="load")){
    st.sigTried=true;
    attemptSigJoin(kind);
    return;
  }
  if(st){st.done=true;if(st.timer){clearTimeout(st.timer);st.timer=null;}}
  cleanupAttemptPeer();
  $("btnCreate").disabled=false;$("btnJoin").disabled=false;
  var code=st?st.code:net.code,msg;
  if(kind==="unavailable"){
    msg="找不到房間 "+code+"：請確認房主還在等待畫面、房號正確，再按一次「加入」。";
  }else if(kind==="p2p"){
    msg="連不上：雙方網路建立不了直連。請換個網路（Wi-Fi／5G 互換、關 VPN）再按一次「加入」。";
  }else if(kind==="incompatible"){
    msg="這個瀏覽器不支援連線對戰，請改用 Safari／Chrome 開啟。"+inAppHint();
  }else if(kind==="load"){
    msg="連線元件載入失敗，請重新整理頁面再試一次。";
  }else{
    msg="連不上：這個開啟方式擋下了連線（公開分享連結常見）。請改從 Muse 內開啟遊戲再輸入房號加入，或換個網路再試一次。"+inAppHint();
  }
  netMsg('<span class="err">'+msg+'</span>');
  netStatus("連不上・請重試",false);
  if(!isNetMode()){ /* 加入失敗一律停在可操作的主畫面 */
    game.mode="menu";game.phase="menu";
    $("endScreen").classList.add("hidden");
    $("menu").classList.remove("hidden");
    hideNetLost();
  }
}
/* Reconnect helper for an established PeerJS guest whose link dropped
   mid-match (initial joins go through attemptPeerJoin above). */
function connectToHost(){
  if(!net.peer||net.peer.destroyed)return;
  var conn=net.peer.connect("shuangjian-"+net.code,{reliable:true});
  conn._transport="peerjs";
  setupConn(conn);
}

/* ===== Compact SDP codec (internal) =====
   The automatic HTTPS fallback channel below carries the WebRTC
   offer/answer as compact text (only ufrag/pwd, fingerprint, setup
   and ICE candidates). Players never see or handle these strings —
   they only type the 6-char room code. */
function b64urlEncode(str){
  return btoa(unescape(encodeURIComponent(str)))
    .replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
function b64urlDecode(s){
  s=s.replace(/-/g,"+").replace(/_/g,"/");
  while(s.length%4)s+="=";
  return decodeURIComponent(escape(atob(s)));
}
function encodeSdpCode(kind,sdp){
  var o={k:kind==="offer"?"o":"a",u:"",p:"",f:"",s:"actpass",c:[]};
  var lines=String(sdp||"").split(/\r?\n/);
  for(var i=0;i<lines.length;i++){
    var ln=lines[i];
    if(ln.indexOf("a=ice-ufrag:")===0)o.u=ln.slice(12);
    else if(ln.indexOf("a=ice-pwd:")===0)o.p=ln.slice(10);
    else if(ln.indexOf("a=fingerprint:")===0)
      o.f=ln.slice(14).replace(/^sha-256\s+/i,"").replace(/:/g,"");
    else if(ln.indexOf("a=setup:")===0)o.s=ln.slice(8);
    else if(ln.indexOf("a=candidate:")===0){
      var parts=ln.slice(12).split(" ");
      /* foundation component protocol priority ip port typ type [raddr x rport y] [tcptype z] */
      var cand=[parts[0],parts[1],parts[2],parts[3],parts[4],parts[5],parts[7]];
      for(var j=8;j+1<parts.length;j+=2){
        if(parts[j]==="raddr")cand.push("r"+parts[j+1]);
        else if(parts[j]==="rport")cand.push("p"+parts[j+1]);
        else if(parts[j]==="tcptype")cand.push("t"+parts[j+1]);
      }
      o.c.push(cand);
    }
  }
  return "SXZ1."+b64urlEncode(JSON.stringify(o));
}
function decodeSdpCode(codeText,expectKind){
  var m=String(codeText||"").match(/SXZ1\.([A-Za-z0-9\-_]+)/);
  if(!m)throw new Error("bad signaling payload");
  var o=JSON.parse(b64urlDecode(m[1]));
  var kind=o.k==="o"?"offer":"answer";
  if(expectKind&&kind!==expectKind)throw new Error("wrong signaling kind");
  if(!o.u||!o.p||!o.f)throw new Error("incomplete signaling payload");
  var fp=o.f.replace(/(..)(?=.)/g,"$1:").toUpperCase();
  var lines=["v=0","o=- "+Math.floor(Math.random()*1e15)+" 2 IN IP4 127.0.0.1",
    "s=-","t=0 0","a=group:BUNDLE 0",
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel","c=IN IP4 0.0.0.0",
    "a=ice-ufrag:"+o.u,"a=ice-pwd:"+o.p,
    "a=fingerprint:sha-256 "+fp,"a=setup:"+o.s,"a=mid:0",
    "a=sctp-port:5000","a=max-message-size:262144"];
  (o.c||[]).forEach(function(cand){
    var ln="a=candidate:"+cand[0]+" "+cand[1]+" "+cand[2]+" "+cand[3]+" "+
           cand[4]+" "+cand[5]+" typ "+cand[6];
    for(var j=7;j<cand.length;j++){
      var x=cand[j];
      if(x.charAt(0)==="r")ln+=" raddr "+x.slice(1);
      else if(x.charAt(0)==="p")ln+=" rport "+x.slice(1);
      else if(x.charAt(0)==="t")ln+=" tcptype "+x.slice(1);
    }
    lines.push(ln);
  });
  lines.push("a=end-of-candidates");
  return {type:kind,sdp:lines.join("\r\n")+"\r\n"};
}
function waitIceGathering(pc,timeoutMs){
  return new Promise(function(resolve){
    if(pc.iceGatheringState==="complete"){resolve();return;}
    var done=false;
    function finish(){if(!done){done=true;resolve();}}
    pc.addEventListener("icegatheringstatechange",function(){
      if(pc.iceGatheringState==="complete")finish();
    });
    setTimeout(finish,timeoutMs||5000);
  });
}
/* Adapter so a raw RTCDataChannel (fallback channel) looks like a
   PeerJS connection to setupConn/sendSnapshot (on/open/send/close). */
function makeRtcConn(pc,dc){
  var handlers={},closed=false;
  var conn={open:false,_transport:"https-sig",
    on:function(ev,cb){(handlers[ev]=handlers[ev]||[]).push(cb);},
    send:function(obj){
      if(dc.readyState==="open"){try{dc.send(JSON.stringify(obj));}catch(e){}}
    },
    close:function(){
      try{dc.close();}catch(e){}
      try{pc.close();}catch(e){}
    }};
  function emit(ev,arg){
    (handlers[ev]||[]).slice().forEach(function(cb){
      try{cb(arg);}catch(e){}
    });
  }
  function emitClose(){
    if(closed)return;closed=true;conn.open=false;emit("close");
  }
  dc.onopen=function(){conn.open=true;emit("open");};
  dc.onmessage=function(e){
    var data=null;
    try{data=JSON.parse(e.data);}catch(err){return;}
    emit("data",data);
  };
  dc.onclose=emitClose;
  dc.onerror=function(){if(!conn.open)emitClose();};
  pc.onconnectionstatechange=function(){
    if(pc.connectionState==="failed"||pc.connectionState==="closed")emitClose();
  };
  if(dc.readyState==="open")
    setTimeout(function(){if(!closed){conn.open=true;emit("open");}},0);
  return conn;
}
function newRtcPC(){
  if(!window.RTCPeerConnection)
    throw new Error("這個瀏覽器不支援 WebRTC，請改用 Safari／Chrome 開啟。"+inAppHint());
  return new RTCPeerConnection({iceServers:ICE_SERVERS});
}
/* ===== HTTPS fallback signaling (room code, no broker WebSocket) =====
   If the broker WebSocket is blocked but plain HTTPS is allowed, the
   same room code can still join: the host dual-listens on a public
   HTTPS pub/sub topic named by the room code, the guest publishes its
   (compact) SDP offer there and listens for the answer over SSE.
   Only WebRTC signaling (SDP/ICE candidates, the same data the PeerJS
   broker would relay) touches the topic; game data stays on the direct
   WebRTC channel. If HTTPS to the outside is blocked too, this fails
   fast and the player just sees a plain "連不上，請重試". */
function sigTopic(code){return "shuangjian-xz-"+code+"-sig-v1";}
function sigNonce(){
  var chars="abcdefghjkmnpqrstuvwxyz23456789",s="";
  for(var i=0;i<8;i++)s+=chars[Math.floor(Math.random()*chars.length)];
  return s;
}
function sigPublish(code,kind,from,to,codeText){
  var chunks=[];
  for(var i=0;i<codeText.length;i+=2800)chunks.push(codeText.slice(i,i+2800));
  var chain=Promise.resolve();
  chunks.forEach(function(chunk,idx){
    chain=chain.then(function(){
      var fp;
      try{fp=fetch("https://ntfy.sh/"+sigTopic(code),{
        method:"POST",
        headers:{"Content-Type":"text/plain"},
        body:JSON.stringify({v:1,k:kind,from:from,to:to,
                             part:idx,total:chunks.length,data:chunk})
      });}catch(e){return Promise.reject(e);}
      return fp.then(function(r){
        if(!r.ok)throw new Error("sig publish "+r.status);
      });
    });
  });
  return chain;
}
function sigListen(code,onEnvelope,onState){
  var closed=false,seen={},polling=false,pollTimer=null,es=null;
  var since=Math.floor(Date.now()/1000)-15;
  function deliver(outer){
    if(!outer||outer.event!=="message"||!outer.message)return;
    if(outer.id){
      if(seen[outer.id])return;
      seen[outer.id]=1;
      if(Object.keys(seen).length>500)seen={};
    }
    var env=null;
    try{env=JSON.parse(outer.message);}catch(err){return;}
    if(env&&env.v===1&&env.data)onEnvelope(env);
  }
  function startPolling(){
    if(polling||closed)return;
    polling=true;
    var fails=0,opened=false;
    (function poll(){
      if(closed)return;
      var fp;
      try{
        fp=fetch("https://ntfy.sh/"+sigTopic(code)+"/json?poll=1&since="+since,
                 {headers:{"Accept":"application/x-ndjson"}});
      }catch(e){fp=Promise.reject(e);}
      fp.then(function(r){
        if(!r.ok)throw new Error("sig poll "+r.status);
        return r.text();
      }).then(function(text){
        if(closed)return;
        fails=0;
        if(!opened){opened=true;if(onState)onState("open");}
        String(text||"").split("\n").forEach(function(line){
          if(!line.trim())return;
          var outer=null;
          try{outer=JSON.parse(line);}catch(err){return;}
          if(outer&&outer.time&&outer.time>=since)since=outer.time;
          deliver(outer);
        });
        pollTimer=setTimeout(poll,1200);
      }).catch(function(){
        if(closed)return;
        fails++;
        /* HTTPS to the outside is blocked too: fail fast instead of
           hanging, so the player gets the plain retry message. */
        if(!opened&&fails>=4){if(onState)onState("dead");return;}
        pollTimer=setTimeout(poll,2000);
      });
    })();
  }
  try{
    if(!window.EventSource)throw new Error("no EventSource");
    es=new EventSource("https://ntfy.sh/"+sigTopic(code)+"/sse?since="+since);
  }catch(e){
    /* SecurityError in sandboxed iframe / no EventSource: poll instead. */
    es=null;
    startPolling();
  }
  if(es){
    var esOpened=false,esErrors=0;
    es.onopen=function(){esOpened=true;if(onState)onState("open");};
    es.onmessage=function(e){
      var outer=null;
      try{outer=JSON.parse(e.data);}catch(err){return;}
      deliver(outer);
    };
    es.onerror=function(){
      if(closed)return;
      esErrors++;
      if(!esOpened&&esErrors>=2){
        try{es.close();}catch(err){}
        es=null;
        startPolling();
      }
    };
  }
  return {close:function(){
    closed=true;
    if(pollTimer)clearTimeout(pollTimer);
    if(es){try{es.close();}catch(e){}es=null;}
  }};
}
function makeSigAssembler(){
  var pending={};
  return function(env){
    var key=env.k+":"+env.from+":"+env.to;
    var rec=pending[key];
    if(!rec){rec=pending[key]={total:env.total||1,parts:[],got:0};}
    if(rec.parts[env.part]===undefined){rec.parts[env.part]=env.data;rec.got++;}
    if(rec.got>=rec.total){
      delete pending[key];
      return rec.parts.join("");
    }
    return null;
  };
}
/* Host side: listen for fallback offers while the room is open. */
function startFallbackSig(){
  if(net.sigES||net.role!=="host"||!net.code||net.code.length!==6)return;
  try{
  var assemble=makeSigAssembler();
  var handle=sigListen(net.code,function(env){
    if(env.k!=="o"||env.to!=="host")return;
    var codeText=assemble(env);
    if(!codeText)return;
    if(net.sigHandled[env.from])return;
    net.sigHandled[env.from]=Date.now();
    if(net.conn&&net.conn.open&&!net.paused)return;
    var offer;
    try{offer=decodeSdpCode(codeText,"offer");}catch(e){return;}
    var pc;
    try{pc=newRtcPC();}catch(e){return;}
    net.sigPC=pc;
    pc.ondatachannel=function(e){
      var conn=makeRtcConn(pc,e.channel);
      conn._transport="https-sig";
      if(net.conn&&net.conn.open&&!net.paused){try{conn.close();}catch(err){}return;}
      setupConn(conn);
    };
    pc.setRemoteDescription(offer).then(function(){
      return pc.createAnswer();
    }).then(function(answer){
      return pc.setLocalDescription(answer);
    }).then(function(){
      return waitIceGathering(pc,5000);
    }).then(function(){
      return sigPublish(net.code,"a","host",env.from,
                        encodeSdpCode("answer",pc.localDescription.sdp));
    }).catch(function(){});
  },function(state){
    if(state==="open")net.sigReady=true;
    if(state==="dead"&&net.sigES===handle)net.sigES=null;
  });
  net.sigES=handle;
  }catch(e){net.sigES=null;}
}
/* Guest side: one HTTPS-signaling join attempt with the room code. */
function attemptSigJoin(prevKind){
  var st=net.joinState;
  if(!st||st.done||net.role!=="guest"){joinFinalFail(prevKind);return;}
  st.stage="sig";st.sigPrevKind=prevKind;
  var token=++st.token;
  try{
  cleanupAttemptPeer();
  netMsg("連線中…（自動換一條通道連入房間 "+st.code+"）");
  netStatus("連線中…房號 "+st.code,false);
  var pc,nonce=sigNonce(),assemble=makeSigAssembler(),answered=false;
  try{pc=newRtcPC();}
  catch(e){sigJoinFailed(token);return;}
  net.sigPC=pc;
  var dc,conn;
  try{
    dc=pc.createDataChannel("game",{ordered:true});
    conn=makeRtcConn(pc,dc);
  }catch(e){sigJoinFailed(token);return;}
  conn._transport="https-sig";conn._joinToken=token;conn._sigAttempt=true;
  setupConn(conn);
  dc.addEventListener("open",function(){
    if(net.sigGuestES){try{net.sigGuestES.close();}catch(e){}net.sigGuestES=null;}
    if(st.timer){clearTimeout(st.timer);st.timer=null;}
  });
  if(st.timer)clearTimeout(st.timer);
  st.timer=setTimeout(function(){
    if(net.joinState===st&&st.token===token&&!st.done)
      sigJoinFailed(token);
  },22000);
  var handle=sigListen(st.code,function(env){
    if(env.k!=="a"||env.to!==nonce||answered)return;
    var codeText=assemble(env);
    if(!codeText)return;
    answered=true;
    var answer;
    try{answer=decodeSdpCode(codeText,"answer");}
    catch(e){sigJoinFailed(token);return;}
    pc.setRemoteDescription(answer).catch(function(){sigJoinFailed(token);});
  },function(state){
    /* Both SSE and HTTPS polling are blocked in this environment:
       fail immediately instead of hanging. */
    if(state==="dead"&&net.joinState===st&&st.token===token&&!st.done)
      sigJoinFailed(token);
  });
  net.sigGuestES=handle;
  pc.createOffer().then(function(offer){
    return pc.setLocalDescription(offer);
  }).then(function(){
    return waitIceGathering(pc,5000);
  }).then(function(){
    if(net.joinState!==st||st.token!==token||st.done)return null;
    return sigPublish(st.code,"o",nonce,"host",
                      encodeSdpCode("offer",pc.localDescription.sdp));
  }).catch(function(){
    if(net.joinState===st&&st.token===token&&!st.done)
      sigJoinFailed(token);
  });
  }catch(e){
    /* Any synchronous SecurityError etc. in the fallback path routes
       to the plain retry message, never to the red error box. */
    sigJoinFailed(token);
  }
}
function sigJoinFailed(token){
  var st=net.joinState;
  if(!st||st.done||st.token!==token)return;
  st.token++;
  if(st.timer){clearTimeout(st.timer);st.timer=null;}
  try{if(net.sigGuestES)net.sigGuestES.close();}catch(e){}
  net.sigGuestES=null;
  try{if(net.sigPC)net.sigPC.close();}catch(e){}
  net.sigPC=null;
  if(net.conn&&net.conn._sigAttempt)net.conn=null;
  joinFinalFail(st.sigPrevKind||"broker");
}
function setupConn(conn){
  net.conn=conn;
  conn.on("open",function(){
    net.connected=true;
    net.transport=conn._transport||net.transport||"peerjs";
    if(net.joinTimeout){clearTimeout(net.joinTimeout);net.joinTimeout=null;}
      if(net.joinState){
      net.joinState.done=true;
      if(net.joinState.timer){clearTimeout(net.joinState.timer);net.joinState.timer=null;}
    }
    $("btnCreate").disabled=false;$("btnJoin").disabled=false;
    if(net.role==="host"){
      if(net.paused&&isNetMode()){
        net.paused=false;
        if(net.disconnectTimer){clearTimeout(net.disconnectTimer);net.disconnectTimer=null;}
        hideNetLost();net.lastInputAt=Date.now();
        netStatus("對手已重連・房號 "+net.code,true);
        showBanner("對手重連","繼續對戰",1200);
        try{conn.send({type:"resume",nick:net.myNick});}catch(e){}
        sendSnapshot();
      }else{
        netStatus("對手"+(net.peerNick?"「"+net.peerNick+"」":"")+"已加入・房號 "+net.code,true);
        startMatch("net-host");
        try{conn.send({type:"start",nick:net.myNick});}catch(e){}
        sendSnapshot();
      }
    }else{
      net.paused=false;net.reconnectTries=0;net.lastSnapAt=Date.now();
      if(net.disconnectTimer){clearTimeout(net.disconnectTimer);net.disconnectTimer=null;}
      hideNetLost();
      netStatus("已連上房主・房號 "+net.code,true);
      netMsg("「"+escHtml(net.myNick||"緋衣客")+"」已連上房間 "+net.code+"，等待開戰…");
      try{conn.send({type:"hello",nick:net.myNick});}catch(e){}
    }
  });
  conn.on("data",function(data){
    if(!data||!data.type)return;
    if(net.role==="host"){
      net.lastInputAt=Date.now();
      if(data.type==="input"){
        net.remoteMove=clamp(data.move||0,-1,1);
        net.remoteBlock=!!data.block;
        if(data.pressed)for(var i=0;i<data.pressed.length;i++)pendingRemote[data.pressed[i]]=true;
      }else if(data.type==="ping"){
        try{conn.send({type:"pong",ts:data.ts});}catch(e){}
      }else if(data.type==="rematch"){
        if(game.mode==="net-host"&&(game.phase==="matchEnd"||game.phase==="roundEnd")){
          startMatch("net-host");
          try{conn.send({type:"start",nick:net.myNick});}catch(e){}
          sendSnapshot();
        }
      }else if(data.type==="hello"){
        net.peerNick=sanitizeNick(data.nick)||"緋衣客";
        setFighterNames(net.myNick||"青衫客",net.peerNick);
        netStatus("對手「"+net.peerNick+"」已加入・房號 "+net.code,true);
        if(game.mode==="net-host"){try{conn.send({type:"start",nick:net.myNick});}catch(e){}sendSnapshot();}
      }else if(data.type==="bye"){
        onNetDisconnect("對手離開了房間",true);
      }
    }else{
      if(data.type==="start"){
        if(data.nick)net.peerNick=sanitizeNick(data.nick);
        setFighterNames(net.peerNick||"青衫客",net.myNick||"緋衣客");
        netStatus("對手「"+(net.peerNick||"青衫客")+"」・房號 "+net.code,true);
        if(game.mode!=="net-guest"||game.phase==="matchEnd"||game.phase==="netwait")
          startMatch("net-guest");
      }else if(data.type==="resume"){
        if(data.nick){net.peerNick=sanitizeNick(data.nick);
          setFighterNames(net.peerNick,net.myNick||"緋衣客");}
        net.paused=false;net.lastSnapAt=Date.now();
        if(net.disconnectTimer){clearTimeout(net.disconnectTimer);net.disconnectTimer=null;}
        hideNetLost();
        netStatus("已重連・房號 "+net.code,true);
        showBanner("重連成功","繼續對戰",1200);
      }else if(data.type==="snap"){
        net.lastSnapAt=Date.now();
        net.snaps.push({recv:performance.now(),data:data});
        if(net.snaps.length>4)net.snaps.shift();
        if(game.mode!=="net-guest")startMatch("net-guest");
      }else if(data.type==="pong"){
        net.rtt=Math.round(performance.now()-data.ts);
        if(net.connected&&!net.paused)
          netStatus("連線中・房號 "+net.code+"・延遲 "+net.rtt+"ms",true);
      }else if(data.type==="bye"){
        onNetDisconnect("房主離開了房間",true);
      }
    }
  });
  function connGone(){
    /* A join attempt dying before open is routed through the join
       state machine (retry / classified message), not the generic
       mid-match disconnect path. */
    var st=net.joinState;
    if(net.role==="guest"&&st&&!st.done&&!net.connected&&
       conn._joinToken===st.token){
      if(conn._sigAttempt)sigJoinFailed(st.token);
      else joinFailed("p2p",st.token);
      return;
    }
    if(net.conn!==conn)return; /* stale/duplicate conn event */
    onNetDisconnect();
  }
  conn.on("close",connGone);
  conn.on("error",connGone);
}
/* ===== 斷線一律回主畫面 =====
   任何斷線（對手離開／連線中斷／重連逾時／快照停滯）都不停在戰鬥或
   凍結畫面：先顯示提示並給短暫重連機會（有「回主畫面」按鈕可手動
   離開），逾時自動回主選單。房主的 2 小時房號紀錄不刪，回主畫面後
   會用同一房號重新開房等對手。 */
function showNetLost(text){
  var el=$("netLost");if(!el)return;
  $("netLostText").textContent=text;
  el.classList.add("show");
}
function hideNetLost(){
  var el=$("netLost");if(el)el.classList.remove("show");
  net.disconnectDeadline=0;
}
function returnToMenu(reason){
  var wasHost=net.role==="host";
  if(net.disconnectTimer){clearTimeout(net.disconnectTimer);net.disconnectTimer=null;}
  hideNetLost();
  leaveNet(true); /* 釋放連線物件；房號紀錄保留（2 小時規則） */
  game.mode="menu";game.phase="menu";game.phaseT=0;game.winner=null;
  game.hitstop=0;game.shake=0;game.slowmo=0;flashLevel=0;fovPunch=0;
  camKick.x=camKick.y=camKick.vx=camKick.vy=0;
  comboState.count=0;comboState.owner=null;comboState.dmg=0;updateComboUI(null);
  $("banner").classList.remove("show");
  $("endScreen").classList.add("hidden");
  $("menu").classList.remove("hidden");
  $("netPanel").classList.add("open");
  resetFighter(fighters[0],-3.2,1);resetFighter(fighters[1],3.2,-1);
  fighters[0].wins=0;fighters[1].wins=0;
  fighters[1].ai=null;
  setFighterNames(currentNick("青衫客"),"緋衣客");
  $("who1").textContent="P1";$("who2").textContent="AI";
  $("btnCreate").disabled=false;$("btnJoin").disabled=false;
  updateHUD();
  if(reason)netMsg('<span class="err">'+escHtml(reason)+'</span>已回到主畫面，可以重新開房、輸入房號加入，或先單人對 AI。');
  if(reason)netStatus(reason,false);else hideNetStatus();
  /* 房主回主畫面後用同一房號重新開房等對手（紀錄未刪） */
  if(wasHost)maybeRestoreHostRoom();
}
function armDisconnectReturn(reason,waitMs){
  if(net.disconnectTimer)clearTimeout(net.disconnectTimer);
  net.disconnectDeadline=Date.now()+waitMs;
  net.disconnectTimer=setTimeout(function(){
    net.disconnectTimer=null;
    if(!net.connected&&isNetMode())
      returnToMenu((reason||"連線中斷")+"，重連逾時");
  },waitMs);
}
function onNetDisconnect(reason,immediate){
  if(!net.connected&&!isNetMode())return;
  var wasConnected=net.connected;
  var oldConn=net.conn;
  net.connected=false;net.conn=null;
  try{if(oldConn)oldConn.close();}catch(e){} /* 停滯判定時主動關舊連線，重連才進得來 */
  net.remoteMove=0;net.remoteBlock=false;
  if(!isNetMode()){
    if(net.joinTimeout){clearTimeout(net.joinTimeout);net.joinTimeout=null;}
    $("btnCreate").disabled=false;$("btnJoin").disabled=false;
    if(wasConnected)netStatus(reason||"連線已中斷",false);
    else if(net.role)netMsg('<span class="err">連線中斷，請確認房號正確、房主還在等待，再試一次。</span>');
    return;
  }
  net.paused=true;
  var msg=reason||(net.role==="host"?"對手已斷線":"與房主斷線");
  if(immediate){
    /* 對手主動離開：不用等重連，提示後直接回主畫面 */
    showNetLost(msg+"，回到主畫面…");
    showBanner("連線中斷","回到主畫面",1600);
    armDisconnectReturn(msg,1800);
    return;
  }
  if(net.role==="host"){
    netStatus(msg+"・等待對手以房號 "+net.code+" 重連…",false);
    showBanner("連線中斷","等待對手重連",1800);
    showNetLost(msg+"。等待對手以房號 "+net.code+" 重連（12 秒），逾時自動回主畫面；也可以直接按下方按鈕離開。");
    armDisconnectReturn(msg,12000);
  }else if(net.transport==="https-sig"){
    /* 備援通道無法自動重連：短暫提示後回主畫面重新加入 */
    netStatus(msg+"・回主畫面重新加入",false);
    showBanner("連線中斷","回到主畫面",1800);
    showNetLost(msg+"。此連線方式無法自動重連，將回主畫面，請重新輸入房號加入。");
    armDisconnectReturn(msg,3000);
  }else{
    netStatus(msg+"・自動重連中…",false);
    showBanner("連線中斷","自動重連中",1800);
    showNetLost(msg+"。自動重連中（12 秒），逾時自動回主畫面；也可以直接按下方按鈕離開。");
    net.reconnectTries=0;
    armDisconnectReturn(msg,12000);
    scheduleGuestReconnect();
  }
}
function scheduleGuestReconnect(){
  if(net.reconnectTimer)return;
  net.reconnectTimer=setTimeout(function(){
    net.reconnectTimer=null;
    if(net.connected||net.role!=="guest")return;
    net.reconnectTries++;
    if(net.reconnectTries>4){ /* 約 12 秒上限，逾時回主畫面不卡住 */
      returnToMenu("重連失敗");
      return;
    }
    if(!net.peer||net.peer.destroyed){
      loadPeerJS(function(ok){
        if(!ok){scheduleGuestReconnect();return;}
        var peer=new Peer(guestPeerId(),peerOpts());net.peer=peer;
        peer.on("open",function(){connectToHost();});
        peer.on("disconnected",function(){try{peer.reconnect();}catch(e){}});
        peer.on("error",function(err){
          if(net.connected)return;
          if(isBrokerError(err))scheduleGuestReconnect();
        });
      });
    }else{
      connectToHost();
    }
    scheduleGuestReconnect();
  },2600);
}
/* 連線停滯看門狗：對方分頁被關／凍結時 close 事件可能永遠不來，
   靠心跳時間戳判定斷線，走同一條回主畫面路徑。 */
setInterval(function(){
  if(!isNetMode()||net.paused||game.phase==="menu")return;
  var now=Date.now();
  if(net.role==="guest"){
    if(net.lastSnapAt&&now-net.lastSnapAt>7000)
      onNetDisconnect("與房主連線逾時");
  }else if(net.role==="host"&&net.connected){
    if(net.lastInputAt&&now-net.lastInputAt>7000)
      onNetDisconnect("對手連線逾時");
  }
},1000);
function sendSnapshot(){
  if(net.role!=="host"||!net.conn||!net.conn.open)return;
  var fs=fighters.map(function(f){
    return {x:+f.x.toFixed(3),y:+f.y.toFixed(3),vx:+f.vx.toFixed(2),vy:+f.vy.toFixed(2),
      facing:f.facing,hp:f.hp,qi:Math.round(f.qi),wins:f.wins,state:f.state,
      t:+f.t.toFixed(3),actionName:f.actionName||"",moving:f.moving,
      dodgeDir:f.dodgeDir||0,stunDur:f.stunDur||0.3,invuln:f.invuln>0?1:0};
  });
  try{
    net.conn.send({type:"snap",seq:++net.seq,phase:game.phase,round:game.round,
      names:[fighters[0].name,fighters[1].name],
      timer:+game.timer.toFixed(2),fighters:fs,
      winner:game.winner?fighters.indexOf(game.winner):-1,
      combo:{count:comboState.count,dmg:comboState.dmg,owner:comboState.owner?fighters.indexOf(comboState.owner):-1}});
  }catch(e){}
}
function guestPredict(act){
  var f=fighters[1];
  if(game.phase!=="fight")return;
  var now=performance.now();
  if(act==="light"&&f.y>0.02&&f.state==="jump"){
    f.action=actionFor(f,"jumpAtk");f.actionName="jumpAtk";f.state="attack";f.t=0;f.slashSpawned=false;f.tickIdx=0;
    if(f.action&&f.action.slam)f.vy=Math.min(f.vy,-7.2);
    f.stateSeq++;net.pred={until:now+320};SFX.swing(false,true);return;
  }
  if(f.state!=="idle"&&f.state!=="walk"&&f.state!=="block")return;
  if(act==="light"||act==="heavy"){
    var name=act==="light"?"light1":"heavy";
    f.action=actionFor(f,name);f.actionName=name;f.state="attack";f.t=0;f.slashSpawned=false;f.tickIdx=0;
    f.stateSeq++;net.pred={until:now+320};SFX.swing(act==="heavy",true);
    if(act==="heavy"&&f.action)showMoveName(f.action.name);
  }else if(act==="ult"&&f.qi>=100){
    f.action=actionFor(f,"ult");f.actionName="ult";f.state="ult";f.t=0;f.slashSpawned=false;f.tickIdx=0;
    f.ultFxStage=-1;f.ultRing2=false;f.ultLastX=f.x;
    f.stateSeq++;net.pred={until:now+420};SFX.ultCharge();SFX.ult();
    showMoveName(f.action?f.action.name:"緋月連斬");
    if(!reducedMotion)game.slowmo=Math.max(game.slowmo,0.42);
  }else if(act==="jump"&&f.y<=0.02){
    f.state="jump";f.t=0;f.action=null;f.actionName="";f.stateSeq++;net.pred={until:now+320};SFX.jump();
  }else if(act==="dodge"&&f.y<=0.02){
    f.state="dodge";f.t=0;f.action=null;f.actionName="";
    f.dodgeDir=net.lastLocalMove!==0?Math.sign(net.lastLocalMove):-f.facing;
    f.rollBack=f.dodgeDir*f.facing<0;
    f.stateSeq++;net.pred={until:now+380};SFX.dodge(f.rollBack);
  }
}
function applyGuestSnapshot(dt){
  if(!net.snaps.length)return false;
  var now=performance.now();
  var latest=net.snaps[net.snaps.length-1];
  var renderT=now-75;
  var s0=latest,s1=latest;
  for(var i=0;i<net.snaps.length;i++){
    if(net.snaps[i].recv<=renderT)s0=net.snaps[i];
    if(net.snaps[i].recv>=renderT){s1=net.snaps[i];break;}
  }
  var alpha=(s1===s0)?1:clamp((renderT-s0.recv)/Math.max(1,s1.recv-s0.recv),0,1);
  var d=latest.data;
  /* phase transitions -> banners / end screen */
  if(d.phase!==net.prevPhase){
    var prev=net.prevPhase;net.prevPhase=d.phase;
    if(d.phase==="intro"){
      var names=["第一回合","第二回合","第三回合"];
      showBanner(names[Math.min(d.round-1,2)],"先贏兩回合",1150);SFX.round();
      $("endScreen").classList.add("hidden");
    }else if(d.phase==="fight"&&prev==="intro"){
      showBanner("戰！","",650);
    }else if(d.phase==="roundEnd"){
      var w=d.winner>=0?fighters[d.winner]:null;
      var ko=d.fighters.some(function(x){return x.hp<=0;});
      if(ko&&d.winner>=0&&game.matchDeaths)game.matchDeaths[1-d.winner]++;
      if(ko){showBanner("K.O.",w?w.name+" 拿下此回合":"",2100);SFX.ko();
        if(!reducedMotion)game.slowmo=Math.max(game.slowmo,1.15);}
      else if(!w)showBanner("平手","此回合重賽",1900);
      else showBanner("時間到",w.name+" 血量占優",1900);
    }else if(d.phase==="matchEnd"){
      var mw=d.winner>=0?fighters[d.winner]:null;
      if(d.winner>=0)recordMatchResult(d.winner);
      if(mw){
        $("endTitle").textContent=mw.name+" 勝";
        $("endTitle").style.color=mw===fighters[0]?"#37d6c8":"#ff7a4d";
        $("endSub").textContent=mw===fighters[1]?"你贏了，劍收鞘中":"惜敗，江湖再會";
        setTimeout(function(){if(game.mode==="net-guest")$("endScreen").classList.remove("hidden");},900);
      }
    }
  }
  if(d.names&&d.names.length===2)setFighterNames(d.names[0],d.names[1]);
  game.phase=d.phase;game.round=d.round;game.timer=d.timer;
  game.winner=d.winner>=0?fighters[d.winner]:null;
  comboState.count=d.combo?d.combo.count:0;
  comboState.dmg=d.combo?(d.combo.dmg||0):0;
  comboState.owner=d.combo&&d.combo.owner>=0?fighters[d.combo.owner]:null;
  updateComboUI(comboState.owner);
  for(var fi=0;fi<2;fi++){
    var f=fighters[fi],a=s0.data.fighters[fi],b=s1.data.fighters[fi],cur=d.fighters[fi];
    var ix=lerp(a.x,b.x,alpha),iy=lerp(a.y,b.y,alpha);
    /* own-fighter movement prediction + reconciliation */
    if(fi===1&&(cur.state==="idle"||cur.state==="walk"||cur.state==="block")&&cur.y<=0.02&&d.phase==="fight"){
      net.predX=clamp(net.predX+net.lastLocalMove*(fighters[1].cfg.speed||3.95)*dt,-ARENA_X,ARENA_X);
      var err=ix-net.predX;
      if(Math.abs(err)>1.3)net.predX=ix;else net.predX+=err*Math.min(1,dt*7);
      f.x=net.predX;
    }else{
      f.x=ix;if(fi===1)net.predX=ix;
    }
    f.y=iy;f.vx=cur.vx;f.vy=cur.vy;f.facing=cur.facing;
    f.hp=cur.hp;f.qi=cur.qi;f.wins=cur.wins;f.moving=cur.moving;
    f.dodgeDir=cur.dodgeDir;f.stunDur=cur.stunDur;f.invuln=cur.invuln?0.2:0;
    if(cur.state==="dodge")f.rollBack=(cur.dodgeDir||0)*cur.facing<0;
    if(cur.state==="walk")f.walkPhase+=dt*10.5;
    /* hp-drop effects */
    var drop=net.prevHp[fi]-cur.hp;
    if(drop>0&&d.phase!=="intro"){
      var hitX=f.x,hitY=PLATFORM_Y+f.y+1.25;
      if(drop<=3&&cur.state==="block"){
        SFX.block();burst(hitX,hitY,0.25,0xbfe6ff,40,3.8,2.8);buzz(12);
        spawnRing(hitX,hitY,0.3,0x9fd4ff);f.recoil=Math.max(f.recoil,0.55);
        game.hitstop=Math.max(game.hitstop,0.07);
        if(!reducedMotion){game.shake=Math.max(game.shake,0.2);
          camKick.vx+=fighters[1-fi].facing*1.1;fovPunch=Math.max(fovPunch,0.9);}
        screenFlash(0.2);
      }else{
        f.flash=1;f.recoil=Math.max(f.recoil,clamp(drop/7,0.8,1.9));
        SFX.hit(drop>=10);
        burst(hitX,hitY,0.25,fighters[1-fi].cfg.hitFx||0xffe9b0,drop>=10?112:64,5.2,4.0);
        spawnHitFlash(hitX,hitY,drop>=10?0xffd76a:0xfff3c4,drop>=10?2.3:1.55);
        burst(hitX,hitY,0.25,0xffe9b0,drop>=10?40:22,3.0,2.5);
        if(drop>=10){spawnRing(hitX,hitY,0.3,0xffd76a);spawnRing(hitX,hitY,0.34,0xffffff);}
        buzz(drop>=14?48:(drop>=10?32:16));
        impactFeedback(fighters[1-fi].facing,drop);
      }
      spawnDmg(f,drop,drop<=3&&cur.state==="block"?"#cfd8e6":(drop>=10?"#ff9a5c":"#ffd76a"));
    }
    net.prevHp[fi]=cur.hp;
    /* state / action transitions -> sounds & callouts */
    if(cur.state!==net.prevState[fi]){
      f.stateSeq++;
      if(cur.state==="parryPose"){
        SFX.parry();screenFlash(0.75);bloomPulse=Math.max(bloomPulse,0.7);
        spawnRing(f.x,PLATFORM_Y+f.y+1.25,0.3,0xffe9b0);
        burst(f.x,PLATFORM_Y+f.y+1.25,0.25,0xffe9b0,26,3.4,2.6);
        showMoveName("彈反！");
        if(!reducedMotion)game.slowmo=Math.max(game.slowmo,0.32);
      }else if(cur.state==="down"||cur.state==="ko"){
        spawnDust(f.x,PLATFORM_Y+0.05,8,1.2,0.9);
      }
      net.prevState[fi]=cur.state;
    }
    if((cur.state==="attack"||cur.state==="ult")&&cur.actionName!==net.prevAction[fi]){
      if(fi===0){ /* opponent swing; own was predicted locally */
        SFX.swing(cur.actionName==="heavy"||cur.actionName==="ult",f.cfg.charId==="fei");
        var oa=actionFor(f,cur.actionName);
        if(oa&&(cur.actionName==="light3"||cur.actionName==="heavy"))showMoveName(oa.name);
        if(cur.actionName==="ult"&&oa){showMoveName(oa.name);screenFlash(0.35);
          spawnGroundRing(f.x,f.cfg.trail,true);}
      }
      f.slashSpawned=false;
    }
    net.prevAction[fi]=(cur.state==="attack"||cur.state==="ult")?cur.actionName:"";
    /* predicted own action overlays snapshot until host confirms */
    var predicted=fi===1&&net.pred&&now<net.pred.until&&
      cur.state!=="attack"&&cur.state!=="ult"&&cur.state!=="hitstun"&&
      cur.state!=="down"&&cur.state!=="ko"&&cur.state!=="stagger";
    if(predicted){
      f.t+=dt;
    }else if(fi===1&&net.lastLocalBlock&&(cur.state==="idle"||cur.state==="walk")&&d.phase==="fight"){
      f.state="block";f.actionName="";f.action=null;
    }else{
      if(fi===1)net.pred=null;
      f.action=cur.actionName?actionFor(f,cur.actionName):null;
      f.state=((cur.state==="attack"||cur.state==="ult")&&!f.action)?"idle":cur.state;
      f.actionName=f.action?cur.actionName:"";
      f.t=cur.t+Math.min(0.12,(now-latest.recv)/1000);
    }
  }
  return true;
}

/* ================= Input ================= */
var heldKeys={},pendingLocal={},pendingRemote={};
/* one local control scheme for single-player and online alike:
   A/D or arrows move, W/up jump, S/down block, F light, G heavy,
   H dodge roll, R ult. The online opponent's inputs arrive via
   pendingRemote (host side only). */
var LOCAL_ACTIONS={jump:["KeyW","ArrowUp"],light:["KeyF"],heavy:["KeyG"],
  dodge:["KeyH"],ult:["KeyR"]};
window.addEventListener("keydown",function(e){
  if(e.target&&(e.target.tagName==="INPUT"||e.target.tagName==="TEXTAREA"))return;
  ensureAudio();
  if(["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Space"].indexOf(e.code)>=0)e.preventDefault();
  if(e.repeat)return;
  heldKeys[e.code]=true;
  for(var la in LOCAL_ACTIONS)
    if(LOCAL_ACTIONS[la].indexOf(e.code)>=0)pendingLocal[la]=true;
  if(game.phase==="menu"&&(e.code==="Enter"||e.code==="Space")&&modelsReady>=2)startMatch("ai");
});
window.addEventListener("keyup",function(e){heldKeys[e.code]=false;});
window.addEventListener("blur",function(){heldKeys={};});
var touchMove=0,touchBlockJoy=false,touchBlockBtn=false;
var joyBase=$("joyBase"),joyKnob=$("joyKnob");
var joyPointerId=null,joyJumpArmed=true;
function joyUpdate(e){
  var r=joyBase.getBoundingClientRect();
  var cx=r.left+r.width/2,cy=r.top+r.height/2;
  var dx=e.clientX-cx,dy=e.clientY-cy;
  var max=r.width*0.34;
  var len=Math.sqrt(dx*dx+dy*dy);
  if(len>max){dx*=max/len;dy*=max/len;}
  joyKnob.style.transform="translate(calc(-50% + "+dx+"px),calc(-50% + "+dy+"px))";
  var nx=dx/max;
  touchMove=Math.abs(nx)<0.16?0:clamp((Math.abs(nx)-0.16)/0.84,0,1)*(nx<0?-1:1);
  touchBlockJoy=dy>max*0.72;
  if(dy<-max*0.78&&joyJumpArmed){
    joyJumpArmed=false;
    pendingLocal.jump=true;
  }
  if(dy>-max*0.35)joyJumpArmed=true;
}
function joyReset(){
  joyPointerId=null;touchMove=0;touchBlockJoy=false;joyJumpArmed=true;
  joyKnob.style.transform="translate(-50%,-50%)";
  joyBase.classList.remove("active");
}
joyBase.addEventListener("pointerdown",function(e){
  e.preventDefault();ensureAudio();
  joyPointerId=e.pointerId;
  try{joyBase.setPointerCapture(e.pointerId);}catch(err){}
  joyBase.classList.add("active");
  joyUpdate(e);
});
joyBase.addEventListener("pointermove",function(e){
  if(joyPointerId!==null&&e.pointerId===joyPointerId){e.preventDefault();joyUpdate(e);}
});
["pointerup","pointercancel"].forEach(function(ev){
  joyBase.addEventListener(ev,function(e){
    if(e.pointerId===joyPointerId){e.preventDefault();joyReset();}
  });
});
joyBase.addEventListener("contextmenu",function(e){e.preventDefault();});
document.querySelectorAll(".skillBtn").forEach(function(btn){
  var act=btn.getAttribute("data-t");
  function down(e){e.preventDefault();ensureAudio();btn.classList.add("on");
    try{btn.setPointerCapture(e.pointerId);}catch(err){}
    if(act==="block")touchBlockBtn=true;
    else{
      pendingLocal[act]=true;
    }}
  function up(e){e.preventDefault();btn.classList.remove("on");
    if(act==="block")touchBlockBtn=false;}
  btn.addEventListener("pointerdown",down);
  btn.addEventListener("pointerup",up);
  btn.addEventListener("pointercancel",up);
  btn.addEventListener("contextmenu",function(e){e.preventDefault();});
});
$("touchToggle").addEventListener("click",function(){
  document.body.classList.toggle("touchUI");ensureAudio();
});
$("btnAI").addEventListener("click",function(){tryFullscreen();leaveNet();startMatch("ai");});
$("btnNet").addEventListener("click",function(){
  ensureAudio();
  showInAppWarn();
  var np=$("netPanel");np.classList.toggle("open");
  if(np.classList.contains("open"))np.scrollIntoView({block:"nearest",behavior:"smooth"});
});
(function initNickAndMute(){
  var savedNick=loadNick();
  if(savedNick){$("nickInput").value=savedNick;net.myNick=savedNick;
    setFighterNames(savedNick,"緋衣客");}
  try{muted=getRoomBackend().store.getItem("shuangjian.mute.v1")==="1";}catch(e){}
  $("btnMute").textContent=muted?"♪ 聲音關":"♪ 聲音開";
})();
$("nickInput").addEventListener("input",function(e){
  var nick=sanitizeNick(e.target.value);
  if(nick){net.myNick=nick;saveNick(nick);
    if(game.mode==="menu"||game.mode==="ai")
      setFighterNames(nick,fighters[1].name);}
});
$("nickInput").addEventListener("keydown",function(e){e.stopPropagation();});
$("btnMute").addEventListener("click",function(){ensureAudio();setMuted(!muted);});
$("btnCreate").addEventListener("click",function(){tryFullscreen();createRoom();});
$("btnCloseRoom").addEventListener("click",function(){ensureAudio();closeRoom();});
$("btnJoin").addEventListener("click",function(){tryFullscreen();joinRoom($("roomInput").value);});
$("roomInput").addEventListener("input",function(e){
  e.target.value=sanitizeRoomCode(e.target.value);
});
$("roomInput").addEventListener("keydown",function(e){
  if(e.key==="Enter")joinRoom($("roomInput").value);
  e.stopPropagation();
});
function copyTextToClipboard(text,done){
  var clip=null;
  try{clip=navigator.clipboard;}catch(e){clip=null;}
  if(clip&&clip.writeText){
    try{clip.writeText(text).then(done,function(){fallbackCopy();});}
    catch(e){fallbackCopy();}
  }else fallbackCopy();
  function fallbackCopy(){
    var ta=document.createElement("textarea");ta.value=text;
    ta.style.position="fixed";ta.style.opacity="0";document.body.appendChild(ta);
    ta.select();try{document.execCommand("copy");done();}catch(e){}
    ta.remove();
  }
}
$("btnCopyCode").addEventListener("click",function(){
  var code=net.code;if(!code)return;
  copyTextToClipboard(code,function(){$("btnCopyCode").textContent="已複製房號 "+code;});
});
$("btnCopyInvite").addEventListener("click",function(){
  var code=net.code;if(!code)return;
  var text="來玩雙劍X戰，連線 PK！房主「"+(net.myNick||"青衫客")+"」房號："+code+"\n"+
    "玩法：開啟遊戲 → 點「連線對戰」→ 輸入房號 → 點「加入」，連上就自動開戰，先贏兩回合。\n"+
    "注意：請用 Safari／Chrome 開啟連結，不要用 LINE 內建瀏覽器；連不上時換個網路再按一次加入。\n"+
    "操作：A/D 移動、W 跳躍、S 格擋、F 輕擊連段、G 重擊、H 閃避翻滾（有無敵幀）、R 氣滿大招；手機用左下搖桿＋右下按鈕。\n"+
    "也可以把 ?room="+code+" 加在遊戲連結後面開啟，會自動帶入房號。";
  copyTextToClipboard(text,function(){$("btnCopyInvite").textContent="已複製邀請文字";});
});
$("btnNetLostHome").addEventListener("click",function(){
  ensureAudio();returnToMenu("已離開連線對戰");
});
$("btnRematch").addEventListener("click",function(){
  tryFullscreen();
  if(game.mode==="net-host"){
    startMatch("net-host");
    if(net.conn&&net.conn.open){try{net.conn.send({type:"start",nick:net.myNick});}catch(e){}sendSnapshot();}
  }else if(game.mode==="net-guest"){
    if(net.conn&&net.conn.open){
      try{net.conn.send({type:"rematch"});}catch(e){}
      $("endSub").textContent="已送出再戰請求，等待房主開局…";
    }else{
      returnToMenu("連線已中斷");
    }
  }else startMatch("ai");
});
$("btnBoard").addEventListener("click",function(){ensureAudio();toggleBoard();});
$("btnBoardEnd").addEventListener("click",function(){
  returnToMenu("");
  toggleBoard(true);
});
$("btnMenu").addEventListener("click",function(){
  returnToMenu("");
});
/* ?room=CODE prefill (shared link). A guest link wins
   over restoring our own remembered host room. Otherwise, if this device
   hosted a room within the last 2 hours, re-host the same code as soon
   as the fighters are ready (so an early join can start the match). */
var hasRoomParam=false;
try{
  var roomParam=new URLSearchParams(window.location.search).get("room");
  if(roomParam){
    hasRoomParam=true;
    $("netPanel").classList.add("open");
    $("roomInput").value=sanitizeRoomCode(roomParam);
    showInAppWarn();
    netMsg("已帶入房號，點「加入」即可連入對戰。");
  }
}catch(e){}
if(!hasRoomParam&&loadHostRoom()){
  var restoreWaited=0;
  var restoreWait=setInterval(function(){
    restoreWaited+=400;
    if(modelsReady>=2||modelsFailed||restoreWaited>=20000){
      clearInterval(restoreWait);
      if(game.mode==="menu"&&game.phase==="menu")maybeRestoreHostRoom();
    }
  },400);
}
document.addEventListener("pointerdown",ensureAudio);

function collectLocalInput(){
  var move=((heldKeys.KeyD||heldKeys.ArrowRight)?1:0)-((heldKeys.KeyA||heldKeys.ArrowLeft)?1:0);
  move+=touchMove;
  var block=!!(heldKeys.KeyS||heldKeys.ArrowDown||touchBlockJoy||touchBlockBtn);
  return {move:clamp(move,-1,1),block:block};
}
function assembleInput(){
  if(isNetMode()){
    var local=collectLocalInput();
    net.lastLocalMove=local.move;net.lastLocalBlock=local.block;
    var pressedList=Object.keys(pendingLocal);
    if(game.mode==="net-host"){
      var f0=fighters[0],f1=fighters[1];
      f0.input.move=local.move;f0.input.block=local.block;
      for(var i=0;i<pressedList.length;i++)f0.input.pressed[pressedList[i]]=true;
      f1.input.move=net.remoteMove;f1.input.block=net.remoteBlock;
      for(var act in pendingRemote)f1.input.pressed[act]=true;
      pendingRemote={};
    }else{
      /* guest: send inputs to host, predict locally */
      if(net.conn&&net.conn.open){
        var changed=local.move!==net.sentMove||local.block!==net.sentBlock;
        if(pressedList.length||changed){
          try{net.conn.send({type:"input",move:local.move,block:local.block,pressed:pressedList});}catch(e){}
          net.sentMove=local.move;net.sentBlock=local.block;
        }
      }
      for(var j=0;j<pressedList.length;j++)guestPredict(pressedList[j]);
    }
    pendingLocal={};
    return;
  }
  /* single-player: local scheme drives 青衫客, AI drives 緋衣客 */
  var local2=collectLocalInput();
  fighters[0].input.move=local2.move;
  fighters[0].input.block=local2.block;
  for(var act2 in pendingLocal)fighters[0].input.pressed[act2]=true;
  pendingLocal={};
}

/* ================= Fighter update ================= */
var lastDt=0.016;
/* Visual-only update: skeletal clip blending (crossfade), sword trail,
   afterimages, hit flash. Used by local simulation and the net guest. */
function updateFighterVisual(f,foe,dt,time){
  if(f.landT>0)f.landT-=dt;
  var d=desiredClip(f);
  var key=d.name+"|"+f.state+"|"+f.actionName+"|"+f.stateSeq+"|"+f.landSeq;
  if(key!==f.clipKey){
    f.clipKey=key;
    playClip(f,d.name,{loop:d.loop,timeScale:d.ts,fade:d.fade,restart:true,
      startTime:d.loop?0:f.t*d.ts});
  }else if(f.currentAction){
    f.currentAction.timeScale=d.ts;
  }
  if(f.state==="ult"&&f.action){
    /* stage 0 = charge, 1..N = pass-through strikes （青衫客5/緋衣客7),
       N+1 = sheathe freeze */
    var ua=f.action,nTicks=ua.ticks.length;
    var stage=f.t>(ua.sheatheAt||1.62)?nTicks+1:0;
    if(stage===0)for(var ui=0;ui<nTicks;ui++)if(f.t>=ua.ticks[ui])stage=ui+1;
    if(stage!==f.ultFxStage){
      f.ultFxStage=stage;
      if(stage===0){
        playClip(f,"ult",{loop:false,fade:0.08,restart:true,timeScale:0.5,startTime:0});
      }else if(stage<=nTicks){
        var isFinal=stage>=nTicks;
        /* fresh swing per strike, faster than the raw clip */
        playClip(f,"ult",{loop:false,fade:0.03,restart:true,
          timeScale:isFinal?1.7:2.8,startTime:0.42});
        var fromX=Math.abs(f.ultLastX-f.x)>1.2?f.ultLastX:
          foe.x-Math.sign((f.x-foe.x)||f.facing)*2.1;
        spawnMeteor(fromX,PLATFORM_Y+f.y+1.28,f.x,PLATFORM_Y+f.y+1.28,
          f.cfg.trail,isFinal);
        spawnGhost(f);
        spawnSlash(f,f.cfg.trail,isFinal,ua.angles[(stage-1)%ua.angles.length]);
        if(f.cfg.charId==="fei") /* 緋月連斬: crossed second red arc */
          spawnSlash(f,0xff8fa3,false,ua.angles[(stage-1)%ua.angles.length]+2.4);
        f.dodgeDir=f.facing;
        if(!reducedMotion)spawnSpeedLines(f);
        SFX.ultSlash(stage);
        if(!reducedMotion){game.shake=Math.max(game.shake,isFinal?0.62:0.2);
          camKick.vx+=f.facing*(isFinal?3.2:1.2);camKick.vy+=isFinal?0.8:0.25;}
        bloomPulse=Math.max(bloomPulse,isFinal?0.9:0.4);
        if(isFinal){ /* closing strike: shockwave + leaves + flash */
          var fx=(f.x+foe.x)/2,fy=PLATFORM_Y+foe.y+1.2;
          spawnRing(fx,fy,0.34,0xffe9b0);
          spawnRing(fx,fy,0.4,0xffffff);
          spawnRing(fx,fy,0.28,f.cfg.trail);
          spawnGroundRing(foe.x,0xffd76a,true);
          spawnHitFlash(fx,fy,0xffe9b0,2.6);
          burst(fx,fy,0.3,0xffe9b0,60,5.4,4.2);
          burstLeaves(foe.x,PLATFORM_Y+0.7,f.facing);
          screenFlash(0.8);fovPunch=Math.max(fovPunch,3.4);
          SFX.ultFinal();buzz(55);
        }
      }else{
        playClip(f,"idle",{loop:true,fade:0.35,restart:true,timeScale:0.7});
        spawnDust(f.x,PLATFORM_Y+0.05,6,1.0,0.7);
        spawnGroundRing(f.x,f.cfg.trail,false);
      }
    }
    if(f.currentAction)
      f.currentAction.timeScale=stage===0?0.5:(stage<=nTicks?(stage<nTicks?2.8:1.7):0.7);
    f.ultLastX=f.x;
  }else if(f.ultFxStage!==-1){
    f.ultFxStage=-1;
  }
  if(f.mixer)f.mixer.update(dt);
  /* walk step dust */
  if(f.state==="walk"&&game.phase==="fight"){
    var side=Math.sin(f.walkPhase)>0?1:-1;
    if(side!==f.stepSide){f.stepSide=side;spawnDust(f.x,PLATFORM_Y+0.04,2,0.4,0.45);}
  }
  if(f.state==="dodge"){
    if(f.prevVisualState!=="dodge"){
      /* roll start: forward = dust burst at feet; backflip = ring + lift */
      spawnDust(f.x,PLATFORM_Y+0.06,f.rollBack?4:7,1.5,1.0,0.32);
      spawnGroundRing(f.x,f.cfg.trail,false);
      if(!reducedMotion){spawnSpeedLines(f);fovPunch=Math.max(fovPunch,1.7);}
      spawnGhost(f);f.streakT=0;
    }
    f.streakT-=dt;
    if(f.streakT<=0){f.streakT=0.042;spawnGhost(f);
      if(!f.rollBack)spawnDust(f.x-(f.dodgeDir||0)*0.25,PLATFORM_Y+0.05,3,0.9,0.75,0.3);}
  }
  if(f.prevVisualState==="dodge"&&f.state!=="dodge"&&f.rollBack){
    /* backflip landing */
    spawnDust(f.x,PLATFORM_Y+0.05,6,1.1,0.8);
    spawnGroundRing(f.x,f.cfg.trail,false);
  }
  updateGhosts(f,dt);
  if(f.state==="ult"&&f.action){
    if(f.t<(f.action.chargeAt||0.45)){ /* charge: motes spiral in, second ground ring at the peak */
      f.chargeT-=dt;
      if(f.chargeT<=0){f.chargeT=0.024;
        var ang=Math.random()*Math.PI*2;
        var rr=1.15-f.t*1.1;
        burst(f.x+Math.cos(ang)*rr,PLATFORM_Y+f.y+1.05+Math.sin(ang)*rr*0.62,0.3,
          f.cfg.trail,4,0.35,0.4);}
      if(f.t>=0.3&&!f.ultRing2){f.ultRing2=true;
        spawnGroundRing(f.x,0xffe9b0,true);
        spawnRing(f.x,PLATFORM_Y+f.y+1.1,0.3,0xffe9b0);}
    }else if(f.t<(f.action.sheatheAt||1.62)){ /* strikes: streaks + afterimages between cuts */
      f.streakT-=dt;
      if(f.streakT<=0){f.streakT=0.032;spawnStreak(f,f.cfg.trail);}
    }
  }
  /* slash arc at strike moment (per-move angle; 緋衣客 double/petal/spin) */
  if(f.state==="attack"&&f.action&&!f.slashSpawned&&f.t>=f.action.hitAt[0]-0.02){
    f.slashSpawned=true;
    var ma=f.action;
    spawnSlash(f,f.cfg.trail,ma.dmg>=10||!!ma.knock,ma.angle==null?-0.5:ma.angle);
    if(ma.double)spawnSlash(f,0xff8fa3,false,ma.angle+2.6);
    if(ma.petals)burstLeaves(foe.x,PLATFORM_Y+0.9,f.facing);
    if(ma.spin){spawnRing(f.x,PLATFORM_Y+f.y+1.1,0.3,f.cfg.trail);
      spawnGroundRing(f.x,f.cfg.trail,false);}
  }
  /* 緋月旋身 extra tick arcs */
  if(f.state==="attack"&&f.action&&f.action.spin){
    f.spinFxT=(f.spinFxT||0)-dt;
    if(f.spinFxT<=0&&f.t>=f.action.hitAt[0]&&f.t<=f.action.hitAt[1]){
      f.spinFxT=0.14;
      spawnSlash(f,f.cfg.trail,false,f.t*22);
    }
  }
  /* swing afterimages: ghost silhouettes through the strike window */
  if((f.state==="attack"||f.state==="ult")&&f.action&&
     f.t>=f.action.hitAt[0]-0.16&&f.t<=f.action.hitAt[1]+0.1){
    f.ghostT-=dt;
    if(f.ghostT<=0){f.ghostT=QUALITY==="desktop"?0.045:0.07;spawnGhost(f);}
  }
  /* root transform */
  f.modelRoot.position.set(f.x,PLATFORM_Y+f.y,0);
  var targetRotY=f.facing*Math.PI/2+f.cfg.modelYaw;
  /* 緋月旋身: whole-body spin through the heavy ticks */
  if(f.state==="attack"&&f.action&&f.action.spin){
    var su=clamp((f.t-f.action.hitAt[0]+0.08)/0.52,0,1);
    targetRotY+=f.facing*su*Math.PI*4;
    f.modelRoot.rotation.y=targetRotY;
  }else{
    var cur=f.modelRoot.rotation.y;
    var diff=((targetRotY-cur+Math.PI*3)%(Math.PI*2))-Math.PI;
    f.modelRoot.rotation.y=cur+diff*(1-Math.exp(-16*dt));
  }
  if(f.state==="dodge"&&f.rollBack){
    /* 後空翻: full backward somersault around body centre (pivot h),
       with a small airborne arc — clearly distinct from the forward
       ground roll, which keeps the roll clip and stays low. */
    var ru=clamp(f.t/0.55,0,1);
    var ease=ru<0.5?2*ru*ru:1-Math.pow(-2*ru+2,2)/2;
    var theta=-(f.dodgeDir||-f.facing)*Math.PI*2*ease;
    var piv=0.92;
    f.modelRoot.rotation.z=theta;
    f.modelRoot.position.x=f.x+piv*Math.sin(theta);
    f.modelRoot.position.y=PLATFORM_Y+f.y+piv*(1-Math.cos(theta))+Math.sin(ru*Math.PI)*0.34;
  }else if(f.recoil>0.003){
    /* graded lean-back recoil around screen-plane axis */
    f.modelRoot.rotation.z=-f.facing*Math.min(f.recoil,1.3)*0.24; /* 後仰約 11–18 度 */
    f.recoil*=Math.exp(-5.2*dt);
  }else f.modelRoot.rotation.z=0;
  /* hit flash + invulnerability translucency/rim glow on real materials:
     while rolling (or otherwise invulnerable) the body goes semi-transparent
     with a pulsing trail-coloured emissive so i-frames read at a glance */
  var invulnFx=f.state==="dodge"||(f.invuln>0&&game.phase==="fight");
  var wantAlpha=invulnFx?0.6:1;
  f.dodgeAlpha=lerp(f.dodgeAlpha,wantAlpha,1-Math.exp(-18*dt));
  if(f.flash>0)f.flash=Math.max(0,f.flash-dt*2.0); /* 閃白拉長到約 0.5 秒 */
  if(f.mats.length&&(f.flash>0||f.flashWas||invulnFx||f.dodgeAlpha<0.995)){
    for(var mi=0;mi<f.mats.length;mi++){
      var mm=f.mats[mi];
      mm.transparent=f.dodgeAlpha<0.995||!!mm.userData.baseTransparent;
      mm.opacity=(mm.userData.baseOpacity==null?1:mm.userData.baseOpacity)*f.dodgeAlpha;
      mm.depthWrite=f.dodgeAlpha>=0.995;
      if(!mm.emissive)continue;
      if(f.flash>0){
        mm.emissive.setHex(0xfff1dc);
        mm.emissiveIntensity=f.flash*1.2;
      }else if(invulnFx){
        mm.emissive.setHex(f.cfg.trail);
        mm.emissiveIntensity=0.38+0.22*Math.sin(time*30);
      }else{
        mm.emissive.setHex(mm.userData.baseEmissive||0);
        mm.emissiveIntensity=mm.userData.baseEmissiveI||1;
      }
    }
  }
  f.flashWas=f.flash>0;
  /* sword trail + blade glow, alpha scaled by tip speed */
  if(f.sword){
    var swinging=false;
    if((f.state==="attack"||f.state==="ult")&&f.action){
      swinging=f.t>=f.action.hitAt[0]-0.2&&f.t<=f.action.hitAt[1]+0.24;
    }
    var tipV=new THREE.Vector3(),baseV=new THREE.Vector3();
    f.sword.tip.getWorldPosition(tipV);
    f.sword.bladeBase.getWorldPosition(baseV);
    var tipSpeed=f.lastTip?tipV.distanceTo(f.lastTip)/Math.max(dt,0.001):0;
    f.lastTip=tipV.clone();
    var wantAlpha=swinging?clamp(0.55+tipSpeed*0.06,0.55,1):0;
    if(f.state==="ult")wantAlpha=f.t<0.45?0.4:(f.t<1.72?1:0.25);
    f.trailAlpha=lerp(f.trailAlpha,wantAlpha,1-Math.exp(-(swinging?36:4.2)*dt));
    f.trail.push(tipV,baseV,f.trailAlpha);
    /* tassel inertia (built-in sword's tassel is skinned, nothing to swing) */
    f.tasselVel=((clamp(tipSpeed*0.06,0,0.9)-f.tasselPos)*40-f.tasselVel*7)*dt+f.tasselVel;
    f.tasselPos+=f.tasselVel*dt;
    if(f.sword.tassel){
      f.sword.tassel.rotation.x=f.tasselPos+Math.sin(time*3+f.x*2)*0.08;
      f.sword.tassel.rotation.z=f.tasselPos*0.6;
    }
    if(f.glow){
      f.glow.position.copy(tipV).lerp(baseV,0.35);
      var glowWant=(f.state==="ult"&&f.t<1.72)?1:f.trailAlpha*0.85;
      f.glow.material.opacity=lerp(f.glow.material.opacity,glowWant,1-Math.exp(-18*dt));
      var gs=0.95+f.trailAlpha*1.25+
        ((f.state==="ult"&&f.t<0.45)?0.5+f.t*2.2:0)+
        ((f.state==="ult"&&f.t>=0.45&&f.t<1.62)?0.9:0);
      f.glow.scale.set(gs,gs,1);
    }
  }
  f.prevVisualState=f.state;
}


function updateFighter(f,foe,dt,time){
  f.t+=dt;
  if(f.invuln>0)f.invuln-=dt;
  if(f.bufferT>0){f.bufferT-=dt;if(f.bufferT<=0)f.buffered=null;}
  /* pressed actions */
  for(var act in f.input.pressed){
    if(f.input.pressed[act])tryAction(f,act);
  }
  f.input.pressed={};
  /* block enter/exit */
  if(game.phase==="fight"&&!isAirborne(f)){
    if(f.input.block&&(f.state==="idle"||f.state==="walk")){
      setState(f,"block");f.blockSince=performance.now()/1000;
    }else if(!f.input.block&&f.state==="block"){
      setState(f,"idle");
    }
  }
  var grounded=!isAirborne(f);
  switch(f.state){
    case "idle": case "walk": {
      var mv=(game.phase==="fight")?f.input.move:0;
      f.moving=mv;
      var targetVx=mv*(f.cfg.speed||3.55);
      f.vx=lerp(f.vx,targetVx,1-Math.exp(-14*dt));
      if(Math.abs(mv)>0.12){if(f.state!=="walk")setState(f,"walk");f.walkPhase+=dt*10.5*Math.abs(mv);}
      else if(f.state!=="idle")setState(f,"idle");
      break;
    }
    case "block": f.vx=lerp(f.vx,0,1-Math.exp(-10*dt));break;
    case "attack": case "ult": {
      if(game.phase==="fight")resolveAttackHit(f,foe);
      /* resolveAttackHit can change our own state mid-frame: a parried
         attack switches us to "stagger" and clears f.action, so bail
         out before touching f.action.dur / hitAt below. */
      if((f.state!=="attack"&&f.state!=="ult")||!f.action)break;
      if(f.state==="attack"&&!isAirborne(f)){
        var a=f.action;
        f.vx=(f.t>=a.hitAt[0]-0.05&&f.t<=a.hitAt[1])?f.facing*((a.lunge||1.15)*1.55+0.35):lerp(f.vx,0,1-Math.exp(-9*dt)); /* 前衝加速：劍到人到 */
      }
      if(f.t>=f.action.dur){
        if(f.buffered&&game.phase==="fight"){
          var nxt=f.buffered;f.buffered=null;
          var na=actionFor(f,nxt);
          f.x+=f.facing*(na?na.stepIn:0.12);
          startAttack(f,nxt);
        }else setState(f,isAirborne(f)?"jump":"idle");
      }
      break;
    }
    case "dodge":
      f.vx=lerp(f.vx,0,1-Math.exp(-3.2*dt));
      if(f.t>=0.55)setState(f,"idle");
      break;
    case "jump": {
      var mv2=(game.phase==="fight")?f.input.move:0;
      f.vx=lerp(f.vx,mv2*(f.cfg.speed||3.55)*0.76,1-Math.exp(-4*dt));
      break;
    }
    case "hitstun": f.vx=lerp(f.vx,0,1-Math.exp(-6*dt));
      if(f.t>=(f.stunDur||0.3))setState(f,isAirborne(f)?"jump":"idle");break;
    case "stagger": f.vx=lerp(f.vx,0,1-Math.exp(-6*dt));
      if(f.t>=0.85)setState(f,"idle");break;
    case "parryPose": f.vx=lerp(f.vx,0,1-Math.exp(-8*dt));
      if(f.t>=0.38)setState(f,"idle");break;
    case "down": f.vx=lerp(f.vx,0,1-Math.exp(-5*dt));
      if(f.t>=0.9&&grounded){setState(f,"getup");f.invuln=Math.max(f.invuln,0.65);}break;
    case "getup": f.vx=0;if(f.t>=0.8)setState(f,"idle");break;
    case "ko": f.vx=lerp(f.vx,0,1-Math.exp(-4*dt));break;
    case "win": f.vx=0;break;
  }
  /* vertical physics */
  if(f.y>0||f.vy>0){
    f.vy-=15.5*dt;f.y+=f.vy*dt;
    if(f.y<=0){
      f.y=0;f.vy=0;
      if(f.state==="jump"){setState(f,"idle");f.landT=0.32;f.landSeq++;}
      else if(f.state==="attack"&&f.actionName==="jumpAtk"){
        if(f.action&&f.action.slam){ /* 緋燕墜 landing shockwave */
          spawnGroundRing(f.x,f.cfg.trail,true);
          spawnRing(f.x,PLATFORM_Y+0.35,0.3,f.cfg.trail);
          burst(f.x,PLATFORM_Y+0.3,0.3,f.cfg.trail,34,3.6,2.4);
          if(!reducedMotion){game.shake=Math.max(game.shake,0.34);camKick.vy-=0.7;}
          screenFlash(0.3);buzz(20);
        }
        setState(f,"idle");
      }
      spawnDust(f.x,PLATFORM_Y+0.05,f.state==="down"||f.state==="ko"?9:5,1.1,0.8);
      if(f.state==="down"||f.state==="ko")spawnGroundRing(f.x,0xcbb59a,false);
      SFX.land();
    }
  }
  f.x=clamp(f.x+f.vx*dt,-ARENA_X,ARENA_X);
  /* facing */
  if((f.state==="idle"||f.state==="walk"||f.state==="block")&&game.phase!=="menu"){
    var d=foe.x-f.x;
    if(Math.abs(d)>0.05)f.facing=d>0?1:-1;
  }
  updateFighterVisual(f,foe,dt,time);
}
function separateFighters(){
  var a=fighters[0],b=fighters[1];
  if(a.state==="down"||b.state==="down"||a.state==="ko"||b.state==="ko")return;
  if(Math.abs(a.y-b.y)>0.9)return;
  var dx=b.x-a.x,min=0.74;
  if(Math.abs(dx)<min){
    var push=(min-Math.abs(dx))/2*(dx>=0?1:-1);
    a.x=clamp(a.x-push,-ARENA_X,ARENA_X);
    b.x=clamp(b.x+push,-ARENA_X,ARENA_X);
  }
}

/* ================= Post-processing (desktop bloom) ================= */
var composer=null,bloomPass=null;
if(QUALITY==="desktop"&&!SOFTWARE_GL&&THREE.EffectComposer&&THREE.UnrealBloomPass){
  try{
    composer=new THREE.EffectComposer(renderer);
    composer.addPass(new THREE.RenderPass(scene,camera));
    bloomPass=new THREE.UnrealBloomPass(new THREE.Vector2(window.innerWidth/2,window.innerHeight/2),0.68,0.55,0.52);
    composer.addPass(bloomPass);
    if(THREE.OutputPass)composer.addPass(new THREE.OutputPass());
  }catch(e){composer=null;}
}

function resize(){
  var w=window.innerWidth,h=window.innerHeight;
  renderer.setSize(w,h);
  camera.aspect=w/h;
  camera.fov=camera.aspect<0.62?66:(camera.aspect<1.05?54:42);
  window.__baseFov=camera.fov;
  camera.updateProjectionMatrix();
  if(composer)composer.setSize(w,h);
}
window.addEventListener("resize",resize);
window.addEventListener("orientationchange",function(){
  setTimeout(resize,60);setTimeout(resize,320);
});
document.addEventListener("fullscreenchange",function(){setTimeout(resize,60);});
if(window.visualViewport)window.visualViewport.addEventListener("resize",resize);
resize();

/* ================= Main loop ================= */
var clock=new THREE.Clock();
var lastWinW=window.innerWidth,lastWinH=window.innerHeight;
var elapsed=0,demoT=2.2,demoAlt=0,hudT=1;
var fpsAcc=0,fpsN=0,fpsWatchT=0,downgraded=false;
var camX=0,camDist=10.5;
function frame(){
  requestAnimationFrame(frame);
  try{
    var realDt=Math.min(clock.getDelta(),0.05);
    elapsed+=realDt;
    if(window.innerWidth!==lastWinW||window.innerHeight!==lastWinH){
      lastWinW=window.innerWidth;lastWinH=window.innerHeight;resize();
    }
    /* fps watchdog: downgrade once if struggling */
    if(!downgraded&&game.phase==="fight"){
      fpsAcc+=realDt;fpsN++;fpsWatchT+=realDt;
      if(fpsWatchT>3){
        if(fpsAcc/Math.max(1,fpsN)>0.026){
          downgraded=true;composer=null;
          renderer.setPixelRatio(1.15);resize();
        }
        fpsAcc=0;fpsN=0;fpsWatchT=0;
      }
    }
    var scale=1,hitstopActive=game.hitstop>0;
    if(game.hitstop>0){game.hitstop-=realDt;scale=0.07;}
    else if(game.slowmo>0){game.slowmo-=realDt;scale=0.28;}
    var dt=realDt*scale;
    /* 頓幀只凍角色，火花／衝擊波照常飛，衝擊感不被吃掉 */
    var fxDt=hitstopActive?realDt:dt;
    lastDt=Math.max(dt,0.0001);

    assembleInput();
    if(game.mode==="ai"&&fighters[1].ai)updateAI(fighters[1],fighters[0],dt);
    /* net heartbeat / snapshot streaming */
    if(game.mode==="net-host"&&net.connected){
      net.snapT+=realDt;
      if(net.snapT>=1/30){net.snapT=0;sendSnapshot();}
    }
    if(game.mode==="net-guest"&&net.conn&&net.conn.open){
      net.inputT+=realDt;net.pingT+=realDt;
      if(net.inputT>=0.12){
        net.inputT=0;
        try{net.conn.send({type:"input",move:net.lastLocalMove,block:net.lastLocalBlock,pressed:[]});}catch(e){}
      }
      if(net.pingT>=2){
        net.pingT=0;
        try{net.conn.send({type:"ping",ts:performance.now()});}catch(e){}
      }
    }
    var netGuest=game.mode==="net-guest";
    var netFrozen=isNetMode()&&net.paused;

    /* phase timers (host / local only; guest follows snapshots) */
    if(netGuest||netFrozen){
      /* driven by snapshot or paused on disconnect */
    }else if(game.phase==="intro"){
      game.phaseT+=realDt;
      if(game.phaseT>=1.15){
        game.phase="fight";game.phaseT=0;
        showBanner("戰！","",650);
      }
    }else if(game.phase==="fight"){
      game.timer-=dt;
      if(game.timer<=0){
        game.timer=0;
        var a=fighters[0],b=fighters[1];
        if(a.hp===b.hp)endRound(null,"draw");
        else endRound(a.hp>b.hp?a:b,"time");
      }
    }else if(game.phase==="roundEnd"){
      game.phaseT+=realDt;
      if(game.phaseT>=2.3)finishRoundEnd();
    }
    /* menu attract demo slashes */
    if(game.phase==="menu"){
      demoT-=realDt;
      if(demoT<=0){
        demoT=rand(2.6,4.2);
        var df=fighters[demoAlt%2];demoAlt++;
        if(df.state==="idle")startAttack(df,demoAlt%3===0?"heavy":"light1");
      }
    }
    if(comboState.timer>0){
      comboState.timer-=realDt;
      if(comboState.timer<=0){comboState.count=0;comboState.owner=null;updateComboUI(null);}
    }

    if(netGuest){
      if(!netFrozen)applyGuestSnapshot(dt);
      updateFighterVisual(fighters[0],fighters[1],dt,elapsed);
      updateFighterVisual(fighters[1],fighters[0],dt,elapsed);
    }else if(netFrozen){
      updateFighterVisual(fighters[0],fighters[1],dt,elapsed);
      updateFighterVisual(fighters[1],fighters[0],dt,elapsed);
    }else{
      updateFighter(fighters[0],fighters[1],dt,elapsed);
      updateFighter(fighters[1],fighters[0],dt,elapsed);
      separateFighters();
    }
    updateSparks(fxDt);
    updateHitFlashes(fxDt);
    updateLeaves(realDt,elapsed);
    updateRings(fxDt);
    updateDust(fxDt);
    updateSlashes(fxDt);
    updateStreaks(fxDt);
    updateMeteors(fxDt);
    document.body.classList.toggle("cine",
      fighters[0].state==="ult"||fighters[1].state==="ult");
    updateSpeedLines(dt);
    updateDmg(realDt);
    flashLevel=Math.max(0,flashLevel-realDt*3.4);
    document.getElementById("flash").style.opacity=String(reducedMotion?0:flashLevel*0.55);
    fovPunch*=Math.exp(-6.5*realDt);
    bloomPulse*=Math.exp(-5.5*realDt);
    if(bloomPass)bloomPass.strength=0.68+bloomPulse*1.5;
    hudT+=realDt;if(hudT>0.09){hudT=0;updateHUD();}

    /* ambient life */
    for(var bi=0;bi<banners.length;bi++){
      banners[bi].rotation.y=Math.sin(elapsed*0.9+bi*2.1)*0.14;
      banners[bi].rotation.x=Math.sin(elapsed*0.7+bi)*0.03;
    }
    for(var li=0;li<lanternLights.length;li++){
      var L=lanternLights[li];
      L.light.intensity=L.base*(0.88+0.12*Math.sin(elapsed*9+L.seed)+0.05*Math.sin(elapsed*23+L.seed*3));
    }
    var mp=moteGeo.attributes.position.array;
    for(var i=0;i<moteCount;i++){
      mp[i*3]+=Math.sin(elapsed*0.4+i)*0.0012-0.0016;
      mp[i*3+1]+=0.0018+Math.sin(elapsed+i*1.7)*0.0008;
      if(mp[i*3+1]>5.8)mp[i*3+1]=0.2;
      if(mp[i*3]<-11.5)mp[i*3]=11.5;
    }
    moteGeo.attributes.position.needsUpdate=true;

    /* camera */
    var mid=(fighters[0].x+fighters[1].x)/2;
    var sep=Math.abs(fighters[0].x-fighters[1].x);
    var aspect=camera.aspect;
    var baseDist=aspect>1.5?9.4:(aspect>1.05?11.2:12.2);
    var wantDist=baseDist+clamp(sep-4.5,0,7)*0.5;
    var wantX=clamp(mid*0.55,-3.6,3.6);
    if(game.phase==="menu"){
      wantX=Math.sin(elapsed*0.16)*1.7;
      wantDist=aspect>1.05?10.2:12.0;
    }
    var ultF=fighters[0].state==="ult"?fighters[0]:
      (fighters[1].state==="ult"?fighters[1]:null);
    var camRate=4.5;
    if(ultF&&game.phase==="fight"){
      var ultFoe=fighters[1-fighters.indexOf(ultF)];
      if(ultF.t<0.45){ /* close-up on the charging swordsman */
        wantX=clamp(ultF.x*0.82,-3.8,3.8);
        wantDist*=0.78;camRate=6.5;
      }else if(ultF.t<1.72){ /* track the pass-through strikes */
        wantX=clamp((ultF.x*0.62+ultFoe.x*0.38)*0.8,-3.8,3.8);
        wantDist*=0.9;camRate=8;
      }
    }
    var ck=1-Math.exp(-camRate*realDt);
    camX=lerp(camX,wantX,ck);
    camDist=lerp(camDist,wantDist,ck);
    game.shake=Math.max(0,game.shake-realDt*2.1);
    /* 方向性衝擊彈簧：被砍的方向推鏡頭，再彈回來（不是純隨機抖） */
    camKick.vx+=(-camKick.x*95-camKick.vx*11)*realDt;
    camKick.vy+=(-camKick.y*95-camKick.vy*11)*realDt;
    camKick.x+=camKick.vx*realDt;camKick.y+=camKick.vy*realDt;
    var shx=reducedMotion?0:(Math.random()-0.5)*game.shake*0.55+camKick.x*0.14;
    var shy=reducedMotion?0:(Math.random()-0.5)*game.shake*0.4+camKick.y*0.12;
    camera.position.set(camX+shx,2.05+shy,camDist);
    camera.lookAt(camX*1.25+camKick.x*0.05,1.32+camKick.y*0.04,0);
    if(game.shake>0.01&&!reducedMotion)camera.rotation.z+=(Math.random()-0.5)*game.shake*0.04+camKick.x*0.008;
    var wantFov=(window.__baseFov||42)+(reducedMotion?0:fovPunch);
    if(Math.abs(camera.fov-wantFov)>0.02){camera.fov=wantFov;camera.updateProjectionMatrix();}

    /* menu (incl. waiting for an online opponent) is covered by the opaque
       cover art, so skip the GPU render there; game logic/net heartbeat
       above keep running, and rendering resumes the frame a match starts */
    if(game.phase!=="menu"){
      if(composer)composer.render();
      else renderer.render(scene,camera);
    }
  }catch(err){
    showErr("發生錯誤："+(err&&err.message?err.message:err));
    if(window.console)console.error(err);
  }
}
updateHUD();
frame();
/* exposed for verification */
window.__fight={fighters:fighters,game:game,startMatch:startMatch,tryAction:tryAction,modelsReady:function(){return modelsReady;},
  net:net,createRoom:createRoom,joinRoom:joinRoom,leaveNet:leaveNet,sendSnapshot:sendSnapshot,
  closeRoom:closeRoom,maybeRestoreHostRoom:maybeRestoreHostRoom,loadHostRoom:loadHostRoom,
  sanitizeRoomCode:sanitizeRoomCode,encodeSdpCode:encodeSdpCode,decodeSdpCode:decodeSdpCode,
  sigListen:sigListen,sigPublish:sigPublish,attemptSigJoin:attemptSigJoin,getRoomBackend:getRoomBackend,
  sanitizeNick:sanitizeNick,currentNick:currentNick,setFighterNames:setFighterNames,
  music:music,setMuted:setMuted,SFX:SFX,applyHit:applyHit,startAttack:startAttack,
  onNetDisconnect:onNetDisconnect,returnToMenu:returnToMenu,impactFeedback:impactFeedback,
  camKick:camKick,SONG:SONG,
  MOVES:MOVES,actionFor:actionFor,loadBoard:loadBoard,renderBoard:renderBoard,
  recordMatchResult:recordMatchResult,toggleBoard:toggleBoard};
}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",function(){setTimeout(bootGame,0);});
else setTimeout(bootGame,0);
