/**
 * auto-translate-sync.ts
 *
 * Keeps the English edition in step with the Bangla one. When a Bangla article
 * is published (or republished), its English locale (same documentId) is
 * created or refreshed with a Claude translation. See claude-translate.ts for
 * the .env switches.
 *
 * Rules:
 * - Runs in the background a few seconds after the publish, so editors never
 *   wait for the translation, and one publish (which touches several rows)
 *   triggers one translation.
 * - Re-translates only when the Bangla title/summary/body actually changed.
 * - Never overwrites English text that someone edited by hand; flags, cover,
 *   category and author are still kept in sync.
 * - Category and author are linked to their English counterparts by slug.
 * - Unpublishing a Bangla article unpublishes its auto-translated English one.
 */

import { createHash } from 'node:crypto';
import type { Core } from '@strapi/strapi';
import {
  isClaudeTranslateEnabled,
  shouldAutoPublish,
  translateArticleWithClaude,
  translateFieldsWithClaude,
  translateModel,
  estimateCostUsd,
  slugify,
} from './claude-translate.js';

const ARTICLE_UID = 'api::article.article';
const CATEGORY_UID = 'api::category.category';
const AUTHOR_UID = 'api::author.author';
const SOURCE_LOCALE = 'bn-BD';
const TARGET_LOCALE = 'en';
const DEBOUNCE_MS = 5000;
// An English update this much later than our own last write means a person edited it.
const MANUAL_EDIT_GRACE_MS = 5000;

// Bangla slug → English slug, where the two editions name them differently.
const CATEGORY_SLUG_ALIASES: Record<string, string> = {
  'law-and-court': 'law-court',
};
const AUTHOR_SLUG_ALIASES: Record<string, string> = {
  'news-desk': 'desk-news',
};

interface SyncState {
  sourceHash?: string;
  translatedAt?: string;
  enUpdatedAt?: string;
  model?: string;
}

const timers = new Map<string, NodeJS.Timeout>();
const running = new Set<string>();
// Writing the English locale also touches the Bangla rows (Strapi keeps
// non-localized fields in step across locales). Ignore those echo events for a
// short while after our own writes, or every sync would trigger the next one.
const ECHO_IGNORE_MS = 4000;
const quietUntil = new Map<string, number>();

function stateStore(strapi: Core.Strapi) {
  return strapi.store({ type: 'core', name: 'claude-translate' });
}

const MAX_FAILURES = 20;

/** Monthly Claude usage + recent failures, read by the admin dashboard (newsroom plugin). */
async function recordUsage(strapi: Core.Strapi, model: string, inputTokens: number, outputTokens: number) {
  const store = stateStore(strapi);
  const key = `usage:${new Date().toISOString().slice(0, 7)}`;
  const prev: any = (await store.get({ key })) || {};
  await store.set({
    key,
    value: {
      translations: (prev.translations || 0) + 1,
      inputTokens: (prev.inputTokens || 0) + inputTokens,
      outputTokens: (prev.outputTokens || 0) + outputTokens,
      costUsd: +((prev.costUsd || 0) + estimateCostUsd(model, inputTokens, outputTokens)).toFixed(6),
    },
  });
}

async function recordFailure(strapi: Core.Strapi, documentId: string, error: string | null) {
  const store = stateStore(strapi);
  const list: any[] = ((await store.get({ key: 'failures' })) as any[]) || [];
  const rest = list.filter((f) => f.documentId !== documentId);
  if (error) {
    const bn: any = await strapi.documents(ARTICLE_UID as any)
      .findOne({ documentId, locale: SOURCE_LOCALE } as any).catch(() => null);
    rest.unshift({ documentId, title: bn?.title || documentId, error, at: new Date().toISOString() });
  } else if (rest.length === list.length) {
    return; // nothing to clear
  }
  await store.set({ key: 'failures', value: rest.slice(0, MAX_FAILURES) });
}

function hashSource(article: any): string {
  return createHash('sha256')
    .update([article.title || '', article.excerpt || '', article.content || ''].join('\u0000'))
    .digest('hex');
}

/** Queue a sync for one article; repeated calls within DEBOUNCE_MS collapse into one. */
export function scheduleArticleSync(strapi: Core.Strapi, documentId?: string, fromLifecycle = false) {
  if (!documentId) return;
  if (fromLifecycle && (running.has(documentId) || (quietUntil.get(documentId) || 0) > Date.now())) return;
  clearTimeout(timers.get(documentId));
  timers.set(documentId, setTimeout(() => {
    timers.delete(documentId);
    if (running.has(documentId)) {
      // A sync for this article is still running: try again shortly.
      scheduleArticleSync(strapi, documentId);
      return;
    }
    running.add(documentId);
    syncEnglishArticle(strapi, documentId)
      .then(() => recordFailure(strapi, documentId, null))
      .catch((err: any) => {
        const message = err?.message || String(err);
        strapi.log.error(`Auto-translate: article ${documentId} failed: ${message}`);
        return recordFailure(strapi, documentId, message);
      })
      .catch(() => undefined)
      .finally(() => {
        running.delete(documentId);
        quietUntil.set(documentId, Date.now() + ECHO_IGNORE_MS);
      });
  }, DEBOUNCE_MS));
}

async function findEnglishBySlug(strapi: Core.Strapi, uid: string, slug?: string, field = 'slug') {
  if (!slug) return null;
  return strapi.documents(uid as any).findFirst({
    locale: TARGET_LOCALE,
    status: 'published',
    filters: { [field]: slug },
  } as any);
}

async function uniqueEnglishSlug(strapi: Core.Strapi, documentId: string, wanted: string) {
  const base = slugify(wanted) || `article-${documentId.slice(0, 8)}`;
  const clash = await strapi.documents(ARTICLE_UID as any).findFirst({
    locale: TARGET_LOCALE,
    filters: { slug: base, documentId: { $ne: documentId } },
  } as any);
  return clash ? `${base}-${documentId.slice(0, 6)}` : base;
}

/** Fields that are copied (not translated) from the Bangla article. */
async function sharedFields(strapi: Core.Strapi, bn: any) {
  const data: Record<string, any> = {
    cover: bn.cover?.id ?? null,
    videoUrl: bn.videoUrl ?? null,
  };

  // Every boolean placement flag that exists in the current schema (isTopNews, …).
  const attributes = (strapi.contentType(ARTICLE_UID as any) as any)?.attributes || {};
  for (const [name, attr] of Object.entries<any>(attributes)) {
    if (attr?.type === 'boolean' && name.startsWith('is') && name in bn) {
      data[name] = !!bn[name];
    }
  }

  const catSlug = bn.category?.slug;
  // Same slug in both editions (needed for /politics <-> /en/politics); the
  // alias covers sections whose English slug differs.
  const enCategory = (await findEnglishBySlug(strapi, CATEGORY_UID, catSlug))
    || (CATEGORY_SLUG_ALIASES[catSlug] ? await findEnglishBySlug(strapi, CATEGORY_UID, CATEGORY_SLUG_ALIASES[catSlug]) : null);
  if (enCategory) {
    data.category = { set: [{ documentId: enCategory.documentId, locale: TARGET_LOCALE }] };
  } else if (catSlug) {
    strapi.log.warn(`Auto-translate: no English category for "${catSlug}" — English article left without category`);
  }

  // The author type names its slug attribute "Slug".
  const authorSlug = bn.author?.Slug || bn.author?.slug;
  const enAuthor = await findEnglishBySlug(strapi, AUTHOR_UID, AUTHOR_SLUG_ALIASES[authorSlug] || authorSlug, 'Slug');
  if (!enAuthor && authorSlug) {
    strapi.log.warn(`Auto-translate: no English author for "${authorSlug}" — English article left without author`);
  }
  if (enAuthor) {
    data.author = { set: [{ documentId: enAuthor.documentId, locale: TARGET_LOCALE }] };
  }

  return data;
}

async function syncEnglishArticle(strapi: Core.Strapi, documentId: string) {
  const docs = strapi.documents(ARTICLE_UID as any);
  const store = stateStore(strapi);
  const state: SyncState = ((await store.get({ key: documentId })) as SyncState) || {};

  const bn: any = await docs.findOne({
    documentId,
    locale: SOURCE_LOCALE,
    status: 'published',
    populate: { cover: true, category: true, author: true },
  } as any);

  const enDraft: any = await docs.findOne({ documentId, locale: TARGET_LOCALE, status: 'draft' } as any);
  const enPublished: any = await docs.findOne({ documentId, locale: TARGET_LOCALE, status: 'published' } as any);

  // Bangla article was unpublished: take down the English copy we manage.
  if (!bn) {
    if (enPublished && state.translatedAt) {
      await docs.unpublish({ documentId, locale: TARGET_LOCALE } as any);
      strapi.log.info(`Auto-translate: Bangla article ${documentId} unpublished — English version unpublished too`);
    }
    return;
  }

  const sourceHash = hashSource(bn);
  const manuallyEdited = !!enDraft && (
    !state.enUpdatedAt // English version existed before auto-translation managed it
    || new Date(enDraft.updatedAt).getTime() - new Date(state.enUpdatedAt).getTime() > MANUAL_EDIT_GRACE_MS
  );
  const needsTranslation = !enDraft || (!manuallyEdited && state.sourceHash !== sourceHash);

  const data: Record<string, any> = await sharedFields(strapi, bn);
  let usageNote = '';

  if (needsTranslation) {
    strapi.log.info(`Auto-translate: translating "${bn.title}" (${documentId}) with ${translateModel()}…`);
    const started = Date.now();
    const { article, usage } = await translateArticleWithClaude(bn);
    Object.assign(data, {
      title: article.title,
      slug: await uniqueEnglishSlug(strapi, documentId, enDraft?.slug || article.slug),
      excerpt: article.excerpt,
      content: article.content,
      seo: {
        metaTitle: article.seoTitle || article.title,
        metaDescription: article.seoDescription || article.excerpt,
      },
    });
    await recordUsage(strapi, usage.model, usage.inputTokens, usage.outputTokens).catch(() => undefined);
    usageNote = ` [${usage.model}, ${usage.inputTokens} in / ${usage.outputTokens} out tokens, ${Math.round((Date.now() - started) / 1000)}s]`;
  } else if (manuallyEdited) {
    strapi.log.info(`Auto-translate: English version of ${documentId} was edited by hand — keeping its text, syncing other fields`);
  }

  const updated: any = await docs.update({ documentId, locale: TARGET_LOCALE, data } as any);

  // Publish automatically when configured; otherwise a person reviews the draft.
  // A manually edited English version is only republished when it was already live.
  const publish = shouldAutoPublish() && (!manuallyEdited || !!enPublished);
  if (publish) {
    await docs.publish({ documentId, locale: TARGET_LOCALE } as any);
    // Same publish time as the Bangla original, so both home pages list the
    // stories in the same order and show the same date.
    // (Most home sections sort by creation date, so that is copied too.)
    if (bn.publishedAt) {
      await strapi.db.query(ARTICLE_UID as any).updateMany({
        where: { documentId, locale: TARGET_LOCALE, publishedAt: { $notNull: true } },
        data: { publishedAt: bn.publishedAt },
      });
    }
    if (bn.createdAt) {
      await strapi.db.query(ARTICLE_UID as any).updateMany({
        where: { documentId, locale: TARGET_LOCALE },
        data: { createdAt: bn.createdAt },
      });
    }
  }

  const latest: any = await docs.findOne({ documentId, locale: TARGET_LOCALE, status: 'draft' } as any);
  await store.set({
    key: documentId,
    value: {
      sourceHash: needsTranslation ? sourceHash : state.sourceHash,
      translatedAt: needsTranslation ? new Date().toISOString() : state.translatedAt,
      enUpdatedAt: latest?.updatedAt || updated?.updatedAt || new Date().toISOString(),
      model: needsTranslation ? translateModel() : state.model,
    } satisfies SyncState,
  });

  const action = needsTranslation ? (enDraft ? 're-translated' : 'translated') : 'synced fields of';
  strapi.log.info(
    `Auto-translate: ${action} "${data.title || enDraft?.title || bn.title}" → English ${publish ? '(published)' : '(draft, awaiting review)'}${usageNote}`,
  );
}

// ─── Single-type pages (About, Privacy, Footer, …) ───────────────────────────
// Only fills English fields that are still empty, so hand-written English text
// is never overwritten.
async function syncEnglishPage(
  strapi: Core.Strapi,
  uid: string,
  documentId: string,
  textFields: string[],
) {
  const docs = strapi.documents(uid as any);
  const bn: any = await docs.findOne({ documentId, locale: SOURCE_LOCALE } as any);
  if (!bn) return;
  const en: any = await docs.findOne({ documentId, locale: TARGET_LOCALE } as any).catch(() => null);

  const missing: Record<string, string> = {};
  for (const f of textFields) {
    if (bn[f] && !(en && en[f])) missing[f] = bn[f];
  }
  if (!Object.keys(missing).length) return;

  const translated = await translateFieldsWithClaude(missing);
  await docs.update({ documentId, locale: TARGET_LOCALE, data: translated } as any);
  strapi.log.info(`Auto-translate: filled ${Object.keys(translated).length} English field(s) of ${uid.split('::')[1]}`);
}

const PAGE_FIELDS: Record<string, string[]> = {
  'api::about.about': ['title', 'heroDescription', 'missionTitle', 'missionSubtitle', 'teamSectionTitle', 'historyTitle'],
  'api::privacy-policy.privacy-policy': ['title', 'heroDescription', 'content'],
  'api::not-found.not-found': ['notFoundTitle', 'notFoundSubtitle', 'notFoundButtonLabel'],
  'api::global.global': ['siteName', 'siteDescription'],
  'api::footer.footer': [
    'description', 'newsletterText', 'appDescription',
    'newsletterPlaceholder', 'newsletterButtonText',
    'categoryTitle', 'recentPostTitle', 'copyrightText',
    'socialTitle', 'editorialName', 'editorialOffice',
    'editorialAddress1', 'editorialAddress2', 'editorialPhone',
    'editorialEmail', 'editorialEditor', 'editorialPublisher',
    'noMenuItemsText',
  ],
};

export function registerAutoTranslate(strapi: Core.Strapi) {
  if (!isClaudeTranslateEnabled()) {
    strapi.log.info('Auto-translate: disabled (set ANTHROPIC_API_KEY + AUTO_TRANSLATE_ENABLED=true to enable)');
    return;
  }

  strapi.log.info(
    `Auto-translate: enabled (Claude ${translateModel()}, English versions ${shouldAutoPublish() ? 'published automatically' : 'saved as drafts'})`,
  );

  const onArticleRow = (event: any) => {
    const row = event?.result;
    // Only the published Bangla row matters; publish/unpublish create and delete it.
    if (row?.locale === SOURCE_LOCALE && row?.publishedAt) {
      scheduleArticleSync(strapi, row.documentId, true);
    }
  };

  strapi.db.lifecycles.subscribe({
    models: [ARTICLE_UID],
    afterCreate: onArticleRow,
    afterUpdate: onArticleRow,
    afterDelete: onArticleRow,
  } as any);

  for (const [uid, fields] of Object.entries(PAGE_FIELDS)) {
    const onPageRow = (event: any) => {
      const row = event?.result;
      if (row?.locale !== SOURCE_LOCALE || !row?.documentId) return;
      // Background: never make the editor wait for a translation.
      setTimeout(() => {
        syncEnglishPage(strapi, uid, row.documentId, fields)
          .catch((err: any) => strapi.log.error(`Auto-translate: ${uid} failed: ${err?.message || err}`));
      }, DEBOUNCE_MS);
    };
    strapi.db.lifecycles.subscribe({ models: [uid], afterCreate: onPageRow, afterUpdate: onPageRow } as any);
  }
}
