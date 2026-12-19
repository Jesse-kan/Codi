import { test } from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as social from '../supabase/functions/_shared/studio_social.mjs';
const fb = {channel:'FB',url:'https://www.facebook.com/mai',name:'Shop Mai'};
const fb2 = {...fb,url:'https://www.facebook.com/mai2'};
const ig = {channel:'IG',url:'https://www.instagram.com/mai',name:'Shop Mai'};
test('browser and server apply the same social rules',()=>{
  assert.equal(readFileSync('studio-staging/social.mjs','utf8'), readFileSync('supabase/functions/_shared/studio_social.mjs','utf8'));
});
test('pasted profile links discard tracking, keep page id and detect aliases',()=>{
  for(const [ch,input,want] of [
    ['IG','instagram.com/Mai/?igsh=secret',ig.url],
    ['FB','https://m.facebook.com/MAI/?ref=share',fb.url],
    ['FB','https://facebook.com/profile.php?id=12345&foo=9','https://www.facebook.com/profile.php?id=12345'],
    ['FB','https://www.facebook.com/people/Shop-Mai/12345/','https://www.facebook.com/profile.php?id=12345'],
    ['Threads','https://threads.net/@Mai','https://www.threads.com/@mai']
  ]) assert.equal(social.profileUrl(ch,input),want);
  assert.throws(()=>social.links([fb,{...fb,url:'facebook.com/Mai'}]),/trùng/);
});
test('reject mismatched platforms, content, redirects and credentials',()=>{
  for(const url of ['https://instagram.com/mai','https://facebook.com.evil.test/mai','javascript:1','https://x@facebook.com/mai','https://facebook.com/share/foo','https://facebook.com/l.php?u=https://example.org','facebook.com/profile.php','facebook.com/groups','facebook.com/login','facebook.com/abc/posts/10','facebook.com/abc%2Fdef']) {
    assert.throws(()=>social.profileUrl('FB',url),url);
  }
});
test('editors can keep but cannot alter the shop directory, legacy saves preserve it',()=>{
  assert.deepEqual(social.saveLinks('editor',[fb],undefined),[fb]);
  assert.deepEqual(social.saveLinks('owner',[fb],undefined),[fb]);
  assert.throws(()=>social.saveLinks('editor',[fb],[fb2]));
  assert.throws(()=>social.saveLinks('editor',[fb],[]));
  assert.deepEqual(social.saveLinks('owner',[fb],[fb2,ig]),[fb2,ig]);
});
test('approval resolves explicit destinations from the current shop, no implicit page',()=>{
  const saved=[fb,fb2,ig];
  assert.deepEqual(social.targets(saved,['FB'],[fb.url,fb2.url]),[fb,fb2]);
  assert.deepEqual(social.targets([],['FB'],[]),[]);
  assert.throws(()=>social.targets(saved,['FB'],[]));
  assert.throws(()=>social.targets(saved,['IG'],[fb.url,ig.url]));
  assert.throws(()=>social.targets([fb],['FB'],[fb2.url]));
  assert.throws(()=>social.targets(saved,['FB','IG'],[fb.url]));
});
test('plan respects enabled suggestions even when AI suggests a disabled channel',()=>{
  assert.deepEqual(social.suggest({FB:true},['IG']),['FB']);
  assert.deepEqual(social.suggest({FB:true,IG:true},['IG','Threads']),['IG']);
  assert.deepEqual(social.suggest({},['Threads']),[]);
});

test('invalid stored target selection can be reset instead of breaking the list',async()=>{
  const {picker} = await import('../studio-staging/social-ui.mjs');
  assert.match(picker({id:'x',channels:['FB'],targetUrls:{}},[fb],false),/data-reset-targets/);
  assert.throws(()=>social.draftUrls({}),/không hợp lệ/);
  assert.throws(()=>social.draftUrls([null]),/không hợp lệ/);
  assert.deepEqual(social.draftUrls([fb.url]),[fb.url]);
});
