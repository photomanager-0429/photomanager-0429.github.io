/* Validate raster headers before decoding. */
(() => {
  "use strict";
  const ascii=(b,i,n)=>String.fromCharCode(...b.subarray(i,i+n));
  function headerMatches(b,type){
    if(type==="image/jpeg")return b.length>=3&&b[0]===255&&b[1]===216&&b[2]===255;
    if(type==="image/png")return b.length>=24&&[137,80,78,71,13,10,26,10].every((v,i)=>b[i]===v)&&ascii(b,12,4)==="IHDR";
    if(type==="image/webp")return b.length>=20&&ascii(b,0,4)==="RIFF"&&ascii(b,8,4)==="WEBP";
    return false;
  }
  function dimensions(b,type){
    if(!headerMatches(b,type))throw new Error("画像の形式が不正です");
    const d=new DataView(b.buffer,b.byteOffset,b.byteLength);
    if(type==="image/png")return [d.getUint32(16),d.getUint32(20)];
    if(type==="image/jpeg"){
      let i=2;
      while(i<b.length){
        if(b[i++]!==255)break;
        while(i<b.length&&b[i]===255)i++;
        const marker=b[i++];
        if(marker===0xd9||marker===0xda)break;
        if(marker===0x01||marker>=0xd0&&marker<=0xd7)continue;
        if(i+2>b.length)break;
        const len=d.getUint16(i);
        if(len<2||i+len>b.length)break;
        if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)&&len>=8)return [d.getUint16(i+5),d.getUint16(i+3)];
        i+=len;
      }
    }
    if(type==="image/webp"){
      let i=12;
      while(i+8<=b.length){
        const tag=ascii(b,i,4),len=d.getUint32(i+4,true),p=i+8;
        if(p+len>b.length)break;
        if(tag==="VP8X"&&len>=10)return [1+b[p+4]+256*b[p+5]+65536*b[p+6],1+b[p+7]+256*b[p+8]+65536*b[p+9]];
        if(tag==="VP8L"&&len>=5&&b[p]===0x2f){const v=d.getUint32(p+1,true);return [1+(v&0x3fff),1+((v>>>14)&0x3fff)];}
        if(tag==="VP8 "&&len>=10&&b[p+3]===0x9d&&b[p+4]===1&&b[p+5]===0x2a)return [d.getUint16(p+6,true)&0x3fff,d.getUint16(p+8,true)&0x3fff];
        i=p+len+(len%2);
      }
    }
    throw new Error("画像サイズを確認できませんでした");
  }
  function checkDimensions(b,type){
    const [w,h]=dimensions(b,type);
    if(w<1||h<1||w>12000||h>12000||w*h>40000000)throw new Error("画像の解像度が大きすぎます");
    return {width:w,height:h};
  }
  window.PhotoImageSafety=Object.freeze({headerMatches,checkDimensions});
})();
