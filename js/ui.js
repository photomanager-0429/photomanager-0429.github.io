/* 見た目と動きの共通部分（Ver1.03.00）：背景の色（白・黒）、読みやすい文字の色、シートを下へ払って閉じる動き、縦だけのスクロール。
   記録には触れない。背景の色だけを、3グループ共通の設定として端末に覚える。 */
(() => {
  "use strict";
  const THEME_KEY="photo-manager-top-theme"; // Ver1.02.00 のトップの背景の色と同じ場所。1.03.00 から、全部の画面に使う
  const BASE={light:"#ffffff",dark:"#281a21"}; // カードの地の色（css/style.css の --card と同じ）
  const PAGE={light:"#fff6f9",dark:"#1a1016"};
  const DARK_INK="#2a1018";
  const root=document.documentElement;

  // ---------- 背景の色 ----------
  function savedTheme(){try{return localStorage.getItem(THEME_KEY)==="dark"?"dark":"light"}catch(error){return "light"}}
  let current=savedTheme();
  function barColor(color){document.querySelector('meta[name="theme-color"]')?.setAttribute("content",color);}
  function applyTheme(){
    root.dataset.theme=current;
    barColor(PAGE[current]);
    document.querySelectorAll("[data-app-theme]").forEach(button=>button.setAttribute("aria-pressed",String(button.getAttribute("data-app-theme")===current)));
  }
  function setTheme(value){
    current=value==="dark"?"dark":"light";
    try{localStorage.setItem(THEME_KEY,current)}catch(error){/* 覚えられなくても、今の画面の色は変わる */}
    applyTheme();
    window.dispatchEvent(new Event("photo-theme"));
  }
  document.addEventListener("click",event=>{
    const button=event.target instanceof Element?event.target.closest("[data-app-theme]"):null;
    if(button)setTheme(button.getAttribute("data-app-theme"));
  });
  // 別のタブで変えた時も揃える
  window.addEventListener("storage",event=>{if(event.key===THEME_KEY&&savedTheme()!==current){current=savedTheme();applyTheme();window.dispatchEvent(new Event("photo-theme"));}});

  // ---------- 色の計算（#rrggbb だけを扱う） ----------
  /** @param {string} color @returns {number[]|null} */
  function parts(color){
    const match=/^#([0-9a-f]{6})$/i.exec(String(color||""));
    if(!match)return null;
    const value=parseInt(match[1],16);
    return [value>>16&255,value>>8&255,value&255];
  }
  /** a を ratio だけ残して b に混ぜる @param {string} a @param {string} b @param {number} ratio */
  function mix(a,b,ratio){
    const x=parts(a),y=parts(b);
    if(!x||!y)return a;
    return `#${x.map((v,i)=>Math.round(v*ratio+y[i]*(1-ratio)).toString(16).padStart(2,"0")).join("")}`;
  }
  function luminance(color){
    const [r,g,b]=(parts(color)||[0,0,0]).map(v=>{const n=v/255;return n<=.03928?n/12.92:((n+.055)/1.055)**2.4});
    return .2126*r+.7152*g+.0722*b;
  }
  function contrast(a,b){const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);}
  // 淡いメンバーの色を、黒い背景では、色合いを残したまま暗くする。白い背景ではそのまま
  function tone(color){
    const rgb=parts(color);
    if(current!=="dark"||!rgb)return color;
    const max=Math.max(...rgb),min=Math.min(...rgb);
    if(max-min<8)return mix(color,PAGE.dark,.26); // 白・灰色
    // いちばん濃い成分を 0x70 にそろえる。いちばん薄い成分は、もとが淡い色ほど上げる（ピンクと薄ピンクなどの同系色を見分けられるように）
    const low=44+Math.max(0,.3-(max-min)/255)*170;
    return `#${rgb.map(v=>Math.round(low+(v-min)/(max-min)*(112-low)).toString(16).padStart(2,"0")).join("")}`;
  }
  // メンバーの画面の地の色。淡い色をほんの少しだけ混ぜる（白・灰色のメンバーは、無地の灰色）
  function surface(soft){
    const rgb=parts(soft);
    if(!rgb)return null;
    const plain=Math.max(...rgb)-Math.min(...rgb)<8;
    if(current==="dark"){
      const deep=plain?"#4a464e":tone(soft);
      return {page:mix(deep,"#121014",.13),card:mix(deep,"#201d23",.12),tint:mix(deep,"#2b272f",.26),line:mix(deep,"#3a353f",.3)};
    }
    const light=plain?"#d9d6de":soft;
    return {page:mix(light,"#ffffff",.15),card:"#ffffff",tint:mix(light,"#ffffff",.2),line:mix(mix(light,"#8a8590",.8),"#ffffff",.42)};
  }
  // メンバーの色を、文字に使える濃さ（地の色との差 4.5 以上）にする
  function ink(color){
    if(!parts(color))return color;
    const target=current==="dark"?"#ffffff":DARK_INK;
    // 地の色のほかに、淡い色を敷いた所にも置くので、その分の余裕を取る
    for(let ratio=1;ratio>0;ratio-=.08){const next=mix(color,target,ratio);if(contrast(next,BASE[current])>=5.6)return next;}
    return target;
  }
  // 塗りの色と、その上の文字の色。白に近い色は、地の色に溶けないように濃くする。
  // 白い字も黒い字も読みにくい中くらいの明るさの色は、白い字が読める所まで少しだけ濃くする
  function fill(color){
    let next=luminance(color)>.7?mix(color,"#8f8c98",.42):color;
    for(let i=0;i<12&&parts(next)&&contrast("#ffffff",next)<4.7&&contrast(DARK_INK,next)<4.7;i++)next=mix(next,DARK_INK,.96);
    return next;
  }
  function on(color){return contrast("#ffffff",color)>=4.6||contrast("#ffffff",color)>=contrast(DARK_INK,color)?"#ffffff":DARK_INK;}

  // ---------- 縦だけのスクロール ----------
  // 指で動かせる向きは css で縦だけにしている。2本指で拡大している間は、見たい所へ動かせるように全方向に戻す
  const viewport=window.visualViewport;
  if(viewport){
    const sync=()=>root.classList.toggle("zoomed",viewport.scale>1.05);
    viewport.addEventListener("resize",sync);
    sync();
  }

  // ---------- シートを下へ払って閉じる ----------
  const reduced=()=>!!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  /** @type {WeakMap<Element, () => void>} */
  const resets=new WeakMap();
  /** 開き直した時に、前の動きの残りを消す @param {Element} overlay */
  function resetSheet(overlay){resets.get(overlay)?.();}
  /** @param {HTMLElement} overlay @param {HTMLElement} sheet @param {HTMLElement} body @param {() => void} close */
  function setupSheetDrag(overlay,sheet,body,close){
    let mode="",startX=0,startY=0,distance=0,timer=0;
    /** @type {{y: number, t: number}[]} */ let track=[];
    const reset=()=>{
      clearTimeout(timer);timer=0;mode="";distance=0;track=[];
      sheet.classList.remove("swiping");sheet.style.transform="";sheet.style.transition="";overlay.style.background="";
    };
    resets.set(overlay,reset);
    const move=(y,ms)=>{
      sheet.style.transition=ms?`transform ${ms}ms cubic-bezier(.2,.8,.3,1)`:"none";
      sheet.style.transform=y?`translateY(${y}px)`:"translateY(0)";
      overlay.style.background=`rgba(30,12,20,${(.45*Math.max(0,1-y/Math.max(1,sheet.offsetHeight))).toFixed(3)})`;
    };
    sheet.addEventListener("touchstart",event=>{
      const target=event.target instanceof Element?event.target:null;
      if(timer||event.touches.length!==1||target?.closest('input[type="range"],.image-adjust-preview'))return;
      if(target&&body.contains(target)&&body.scrollTop>0)return; // 中を読んでいる途中は、いつものスクロール
      startX=event.touches[0].clientX;startY=event.touches[0].clientY;mode="wait";distance=0;track=[];
    },{passive:true});
    sheet.addEventListener("touchmove",event=>{
      if(!mode)return;
      if(event.touches.length!==1){if(mode==="drag")settle(false);mode="";return;}
      const x=event.touches[0].clientX,y=event.touches[0].clientY,dx=Math.abs(x-startX),dy=y-startY;
      if(mode==="wait"){
        if(dy<0||dx>Math.abs(dy)){if(Math.max(dx,-dy)>6)mode="";return;}
        if(!event.cancelable){mode="";return;}
        event.preventDefault();
        if(dy<6)return;
        mode="drag";startY=y;sheet.classList.add("swiping"); // ここを0にして、動き始めに飛ばないようにする
      }
      event.preventDefault();
      distance=Math.max(0,y-startY);
      track.push({y,t:event.timeStamp});
      while(track.length>2&&event.timeStamp-track[0].t>90)track.shift();
      move(distance,0);
    },{passive:false});
    /** @param {boolean} shut @param {number} [speed] 指の速さ（px/ミリ秒） */
    function settle(shut,speed=0){
      mode="";
      if(reduced()){reset();if(shut)close();return;}
      const height=sheet.offsetHeight,rest=shut?height-distance:distance;
      const ms=Math.round(Math.min(280,Math.max(110,rest/Math.max(speed,1.4))));
      sheet.classList.remove("swiping");
      move(shut?height+20:0,ms);
      timer=window.setTimeout(()=>{reset();if(shut)close();},ms);
    }
    sheet.addEventListener("touchend",event=>{
      if(mode!=="drag"){mode="";return;}
      const first=track[0],last=track[track.length-1];
      const speed=first&&last&&last.t>first.t&&event.timeStamp-last.t<80?(last.y-first.y)/(last.t-first.t):0;
      // 速く払った時は短い距離でも、ゆっくりの時は 90px 以上で閉じる。戻す向きに払った時は閉じない
      settle(speed>.45&&distance>16||distance>=90&&speed>-.2,Math.abs(speed));
    },{passive:true});
    sheet.addEventListener("touchcancel",()=>{if(mode==="drag")settle(false);mode="";},{passive:true});
  }

  // 下から出る画面を開いている間は、Tab で後ろの画面へ出ない（トップの設定も同じ）
  document.addEventListener("keydown",event=>{
    if(event.key!=="Tab")return;
    const overlay=[...document.querySelectorAll(".utility-sheet-overlay:not(.hidden),.member-selector-overlay:not(.hidden)")].pop();
    if(!overlay)return;
    const items=/** @type {HTMLElement[]} */([...overlay.querySelectorAll("button,a[href],input,select,textarea")]).filter(item=>item.getClientRects().length&&!item.matches(":disabled"));
    if(!items.length)return;
    const first=items[0],last=items[items.length-1],now=document.activeElement,inside=items.some(item=>item===now);
    if(event.shiftKey?now===first||!inside:now===last||!inside&&!overlay.contains(now)){event.preventDefault();(event.shiftKey?last:first).focus();}
  });
  applyTheme(); // 画面が出る前に色を決める（この後に出てくるボタンの表示は、読み込みが終わった時に合わせる）
  document.addEventListener("DOMContentLoaded",()=>document.querySelectorAll("[data-app-theme]").forEach(button=>button.setAttribute("aria-pressed",String(button.getAttribute("data-app-theme")===current))));
  window.PhotoUi=Object.freeze({theme:()=>current,surface,setTheme,barColor,pageColor:()=>PAGE[current],mix,tone,ink,fill,on,contrast,resetSheet,setupSheetDrag});
})();
