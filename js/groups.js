/* グループ（＝LOVE・≠ME・≒JOY）の定義。保存場所の名前と、ID がどのグループのものかを決める。
   ＝LOVE の ID と保存場所の名前は、今までのまま変えない（接頭辞も、名前の後ろの付け足しも無い）。 */
(() => {
  "use strict";
  const DEFAULT_ID="equal-love";
  // published: 画面で使えるか。止める時は false にする（記録もデータのファイルも消さない）
  // since: 初めて公開した版。一度付けたら、公開を止めても消さない・変えない（公開済みの ID を守る検査が使う）
  const GROUPS=Object.freeze([
    Object.freeze({id:DEFAULT_ID,name:"＝LOVE",kana:"イコールラブ",mark:"💗",prefix:"",published:true,since:"1.00.00"}),
    Object.freeze({id:"not-equal-me",name:"≠ME",kana:"ノットイコールミー",mark:"💎",prefix:"nme-",published:true,since:"1.02.00"}),
    Object.freeze({id:"nearly-equal-joy",name:"≒JOY",kana:"ニアリーイコールジョイ",mark:"👑",prefix:"njy-",published:true,since:"1.02.00"})
  ]);
  /** @type {Map<string, {id: string, name: string, kana: string, mark: string, prefix: string, published: boolean, since: string}>} */
  const byId=new Map(GROUPS.map(group=>[group.id,group]));
  const prefixes=GROUPS.map(group=>group.prefix).filter(Boolean);
  function has(id){return typeof id==="string"&&byId.has(id);}
  // 指定を忘れた・知らないグループは、ここで必ず止める（＝LOVE とみなして続けない）
  function get(id){
    if(!has(id))throw new Error("グループの指定が正しくありません");
    return byId.get(id);
  }
  // 衣装・メンバーの ID、またはそれで始まる保存キーが、そのグループのものか
  function owns(groupId,value){
    const group=get(groupId);
    if(typeof value!=="string"||!value)return false;
    return group.prefix?value.startsWith(group.prefix)&&value.length>group.prefix.length:!prefixes.some(prefix=>value.startsWith(prefix));
  }
  // 保存場所の名前。＝LOVE は今の名前のまま、ほかは後ろに「:グループID」を付ける
  function storageName(base,groupId){
    const group=get(groupId);
    return group.id===DEFAULT_ID?base:`${base}:${group.id}`;
  }
  // 衣装・追加分・メンバーのファイルの場所。＝LOVE は今までの data/ のまま
  function dataFolder(groupId){return get(groupId).id===DEFAULT_ID?"./data/":`./data/${groupId}/`;}
  // 別のグループの ID が混ざっていたら止める（写真を書く前など、保存の入口の手前で使う）
  function assertOwns(groupId,...values){if(!values.every(value=>owns(groupId,value)))throw new Error("別のグループのデータが混ざっています。中止しました。");}
  // 開いたアドレスの ?group= を読む。指定が無ければ requested は false。決まった名前と一字一句同じ1つだけを認める
  function fromSearch(search){
    const values=new URLSearchParams(search).getAll("group");
    if(!values.length)return {requested:false,id:""};
    return {requested:true,id:values.length===1&&has(values[0])&&get(values[0]).published?values[0]:""};
  }
  window.PhotoGroups=Object.freeze({DEFAULT_ID,ids:Object.freeze(GROUPS.map(group=>group.id)),published:Object.freeze(GROUPS.filter(group=>group.published).map(group=>group.id)),has,get,owns,assertOwns,storageName,dataFolder,fromSearch});
})();
