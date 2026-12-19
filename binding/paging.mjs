// paging.mjs — what a run of pages says, for live-http-release-probe.mjs. Pure, so it is tested without a
// mediator (test/paging.test.mjs).
//
// `pages`: the pages in the order they were read, each a list of entries with an `id`, exactly as the mediator
// gave them (nothing removed). `rankOf(entry)`: the place of the entry among the deposits (0, 1, 2, …), or -1
// for an entry that is none of them.
//
//   distinct      every id once, in the order of its first sight: what there is to count and to release
//   raw           how many entries the pages held in all
//   withinPage    entries whose id came earlier on the same page
//   acrossPages   entries whose id came on an earlier page (and not earlier on the same page)
//   foreign       distinct entries that are no deposit
//   inOrder       the raw sequence, with nothing removed, is strictly rising in the order of deposit: every
//                 entry a deposit, none twice, none before an earlier one. An empty sequence is not in order:
//                 there is nothing to say.
export function tally (pages, rankOf) {
  const seen = new Set(), distinct = [];
  let raw = 0, withinPage = 0, acrossPages = 0, inOrder = true, last = -1;
  for (const page of pages) {
    const here = new Set();
    for (const entry of page) {
      raw++;
      if (here.has(entry.id)) withinPage++;
      else if (seen.has(entry.id)) acrossPages++;
      else distinct.push(entry);
      here.add(entry.id);
      const rank = rankOf(entry);
      if (rank === -1 || rank <= last) inOrder = false; else last = rank;
    }
    for (const id of here) seen.add(id);
  }
  return { distinct, raw, withinPage, acrossPages, foreign: distinct.filter((e) => rankOf(e) === -1).length, inOrder: raw > 0 && inOrder };
}
