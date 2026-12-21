// 単語帳（Firestore の users/*/data/flashcards）のカードを、変更リスト（JSON）どおりに直す・消す・足す
// 変更リスト: {"set":[{"id","old","f":{"pt","ja","note","ex"}}], "del":[{"id","old"}], "add":[[pt, ja, note, ex]], "restore":[カード]}
//   id はカードの id、old は直す前の pt。いまの単語帳でその id の pt が old と違えば、何も書かずに止める
//   直せるのは文字（pt・ja・note・ex）だけ。覚えた記録（ef・interval・nextReview など）はそのまま残る
//   restore は消したカードを写し（backup_doc.mjs）から id・記録ごと戻す。同じ id がもうあれば止める
// 使い方（routine-app で）: node tools/palavras_edit_cards.mjs routine-app-5eff3-firebase-adminsdk-*.json <変更リスト>.json  → 確かめるだけ
//                        末尾に --apply を付けると書く（トランザクションで、サーバーの最新の単語帳に当てる）
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFileSync } from 'fs';
const [keyPath, changesPath, apply] = process.argv.slice(2);
const app = initializeApp({ credential: cert(JSON.parse(readFileSync(keyPath, 'utf8'))) });
const db = getFirestore(app);
const CH = JSON.parse(readFileSync(changesPath, 'utf8'));
const sets = CH.set || [], dels = CH.del || [], adds = CH.add || [], restores = CH.restore || [];
const TEXT = new Set(['pt', 'ja', 'note', 'ex']);
for (const s of sets) for (const k in s.f) if (!TEXT.has(k)) throw new Error('pt・ja・note・ex 以外は直せない: ' + k);
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const key = s => (s || '').toLowerCase().trim();
for (const u of await db.collection('users').listDocuments()) {
  const ref = db.doc(`users/${u.id}/data/flashcards`);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    const tag = u.id.slice(0, 6) + '…';
    const cards = snap.data().cards || [];
    const by = new Map(cards.map(c => [c.id, c]));
    const targets = [...sets, ...dels];
    const bad = targets.filter(x => by.get(x.id)?.pt !== x.old);
    if (targets.length && bad.length === targets.length) { console.log(tag, 'この単語帳には該当するカードが無い → 飛ばす'); return; }
    if (bad.length) {
      console.log(tag, 'リストを作ったあとに変わったカード:', bad.map(x => `${x.old}(いま ${by.get(x.id)?.pt ?? 'なし'})`).join(', '));
      throw new Error('止めた（何も書いていない）');
    }
    const delIds = new Set(dels.map(x => x.id));
    const out = cards.filter(c => !delIds.has(c.id)).map(c => ({ ...c }));
    const outBy = new Map(out.map(c => [c.id, c]));
    for (const s of sets) Object.assign(outBy.get(s.id), s.f);
    const back = restores.filter(c => by.has(c.id));
    if (back.length) { console.log(tag, 'もう単語帳にあるので戻せない:', back.map(c => c.pt).join(', ')); throw new Error('止めた（何も書いていない）'); }
    out.push(...restores.map(c => ({ ...c })));
    const now = Date.now();
    out.push(...adds.map((w, i) => ({
      id: 'fc_' + now + '_' + i + '_' + Math.random().toString(36).slice(2, 6),
      pt: w[0], ja: w[1], note: w[2] || '', ex: w[3] || '',
      ef: 2.5, interval: 0, reps: 0,
      nextReview: today, rEf: 2.5, rInterval: 0, rReps: 0, rNextReview: today, createdAt: now + i,
    })));
    const seen = new Set();
    const dup = out.filter(c => { const k = key(c.pt); if (seen.has(k)) return true; seen.add(k); return false; });
    if (dup.length) { console.log(tag, '直したあと同じ語が2枚になる:', dup.map(c => c.pt).join(', ')); throw new Error('止めた（何も書いていない）'); }
    console.log(tag, `カード ${cards.length} → ${out.length}（直す ${sets.length}・消す ${dels.length}・足す ${adds.length}・戻す ${restores.length}）`, 'today=' + today);
    if (apply !== '--apply') return;
    tx.update(ref, { cards: out });
    console.log(tag, '書いた');
  });
}
