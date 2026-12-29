// 型チェック（npm run typecheck）用のグローバル宣言。ランタイムには含まれない。
// js/*.js は window 経由で共有モジュールを公開しているため、ここで形だけ宣言する。
interface PhotoRulesApi {
  keyPart(value: unknown): boolean;
  eventId(value: unknown): boolean;
  splitKey(key: unknown, parts: number): string[];
  count(value: unknown): boolean;
  [name: string]: any;
}
declare const PhotoRules: PhotoRulesApi;
interface PhotoGroupsApi {
  DEFAULT_ID: string;
  ids: readonly string[];
  published: readonly string[];
  has(id: unknown): boolean;
  get(id: unknown): { id: string; name: string; kana: string; mark: string; prefix: string; published: boolean; since: string };
  owns(groupId: unknown, value: unknown): boolean;
  assertOwns(groupId: unknown, ...values: unknown[]): void;
  dataFolder(groupId: unknown): string;
  storageName(base: string, groupId: unknown): string;
  fromSearch(search: string): { requested: boolean; id: string };
}
declare const PhotoGroups: PhotoGroupsApi;
declare const PhotoStorage: any;
declare const PhotoStore: any;
declare const PhotoMaster: any;
declare const PhotoTop: any;
declare const PhotoUi: any;
declare const PhotoBackup: any;
declare const PhotoImageSafety: any;
interface Window {
  PhotoRules: PhotoRulesApi;
  PhotoGroups: PhotoGroupsApi;
  PhotoStorage: any;
  PhotoStore: any;
  PhotoMaster: any;
  PhotoTop: any;
  PhotoUi: any;
  PhotoBackup: any;
  PhotoImageSafety: any;
  [name: string]: any;
}
// テスト用: ページ内のグローバルに一時的に置く値
interface Window {
  __probe?: any; __inline?: any; __handler?: any; __eval?: any; __fn?: any; __timeout?: any; __violations?: string[];
}
