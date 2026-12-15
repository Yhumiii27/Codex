import { redirect } from 'next/navigation';
import { getCtx } from '@/lib/context';
import { searchHref } from '@/lib/search';

/**
 * « Mes documents » (Norma 2.4, norma/charte/COQUE.md § 2 bis.3: Codex's second business entry): the documents the person
 * owns, as the advanced search lists them (facet Owner), with every other filter of the search at hand.
 */
export default async function MyDocumentsPage() {
  const ctx = await getCtx();
  redirect(searchHref({ facets: { owner: [ctx.user.id] } }));
}
