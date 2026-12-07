import { measuredRoute } from "@/lib/db-measured-route";
import { collectedDateLabel, sourceProvider } from "@/lib/business-data-coverage";
import { VisitQuestions } from "@/components/business/visit-questions";
import type { Metadata } from "next";
import { publicContentCondition } from "@/lib/content-publication-sql";
import { notFound } from "next/navigation";
import Link from "next/link";
import { notDuplicateListing } from "@/lib/db-queries";
import { db } from "@/db/client";
import { businesses, contents } from "@/db/schema";
import { and, eq, ne, sql, desc } from "drizzle-orm";
import { businessStatusNotice, regionCountSentence } from "@/lib/business-status-wording";
import { resolveBusinessDetail, sameRegionCondition } from "@/lib/business-detail-resolve";
import { BusinessDisambiguation } from "@/components/business/business-disambiguation";
import { localBusinessSchema, breadcrumbSchema } from "@/lib/seo/structured-data";
import type { CategoryId } from "@/lib/category";
import { YmylDisclaimer } from "@/components/content/ymyl-disclaimer";
import { CategoryCta } from "@/components/content/category-cta";
import { ShareButtons } from "@/components/content/share-buttons";
import { AdSlot } from "@/components/ads/ad-slot";
import { adsPolicyAttrs } from "@/lib/ads-policy";
import { evaluateDetailTarget } from "@/lib/business-detail-match";
import { classifyListing } from "@/lib/listing-state";
import { DataCoverage } from "@/components/business/data-coverage";
import { AdPolicyProvider } from "@/components/providers/ad-policy-provider";
import { BusinessViewTracker } from "@/components/analytics/business-view-tracker";
import { BusinessContactLinks } from "@/components/analytics/business-contact-links";
import { getAddressRegionConsistency } from "@/lib/business-listing";

export const revalidate = 86400;

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://petjigi.kr";

const TYPE_LABEL: Record<string, string> = {
  vet: "동물병원",
  grooming: "펫미용",
  boarding: "펫호텔",
  funeral: "장묘업체",
  sale: "분양업체",
  registration: "동물등록 대행기관",
  breeder: "브리더",
  transport: "반려동물 운송",
  exhibition: "체험전시",
};

const TYPE_EMOJI: Record<string, string> = {
  vet: "🏥",
  grooming: "✂️",
  boarding: "🏠",
  funeral: "🕊️",
  sale: "🐾",
  registration: "🪪",
  breeder: "🐕",
  transport: "🚗",
  exhibition: "🎪",
};

const TYPE_CATEGORY: Record<string, CategoryId> = {
  vet: 3,
  grooming: 5,
  boarding: 5,
  funeral: 6,
  sale: 1,
  registration: 1,
  breeder: 1,
  transport: 5,
  exhibition: 5,
};

async function generateMetadataImpl({
  params,
}: {
  params: Promise<{ sigungu: string; type: string; slug: string }>;
}): Promise<Metadata> {
  // The shared route tree keeps the legacy public URL /:type/:sigungu/:slug.
  const { sigungu: type, type: sigungu, slug } = await params;
  const name = decodeURIComponent(slug);
  const typeLabel = TYPE_LABEL[type] ?? type;

  const target = await resolveBusinessDetail(type, sigungu, name);
  const { region, match } = target;
  if (match.kind === "missing") notFound();
  const location = region.sigunguName ?? sigungu;
  const title = `${name} ${typeLabel} | ${location} | 펫지기`;
  const description = `${location} ${name} ${typeLabel} — 위치, 연락처, 주변 시설 정보. 공공데이터 기반.`;
  // URL만으로 지역이나 업체가 하나로 정해지지 않는 페이지는 색인하지 않는다(목록과 같은 정책).
  const eligibility = evaluateDetailTarget(target, TYPE_CATEGORY[type] ?? 1);
  const robots = eligibility.indexable ? undefined : { index: false, follow: true };

  return {
    title,
    description,
    ...(robots ? { robots } : {}),
    openGraph: {
      title,
      description,
      images: [
        {
          url: `/${type}/${sigungu}/${slug}/opengraph-image`,
          width: 1200,
          height: 630,
          alt: title,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [`/${type}/${sigungu}/${slug}/opengraph-image`],
    },
    alternates: { canonical: `/${type}/${sigungu}/${slug}` },
  };
}

async function BusinessDetailPage({
  params,
}: {
  params: Promise<{ sigungu: string; type: string; slug: string }>;
}) {
  const { sigungu: type, type: sigungu, slug } = await params;
  const name = decodeURIComponent(slug);

  const target = await resolveBusinessDetail(type, sigungu, name);
  const { region, match } = target;
  if (match.kind === "missing") notFound();
  if (match.kind === "ambiguous") {
    return (
      <BusinessDisambiguation
        name={name}
        typeLabel={TYPE_LABEL[type] ?? type}
        listingHref={`/${sigungu}/${type}`}
        candidates={match.candidates}
      />
    );
  }
  const business = match.business;

  const nearby = await db
    .select()
    .from(businesses)
    .where(and(sameRegionCondition(business), eq(businesses.status, "active"), notDuplicateListing, ne(businesses.id, business.id)))
    .limit(6);

  const sameTypeCount = await db
    .select({ count: sql<number>`count(*)` })
    .from(businesses)
    .where(
      and(eq(businesses.type, type), sameRegionCondition(business), eq(businesses.status, "active"), notDuplicateListing)
    )
    .get();

  const statusNotice = businessStatusNotice(type, business.status);
  const categoryId = TYPE_CATEGORY[type] ?? 1;
  const typeLabel = TYPE_LABEL[type] ?? type;
  const typeEmoji = TYPE_EMOJI[type] ?? "📍";
  const locationName = region.sigunguName ?? sigungu;
  const sidoName = region.sidoName;
  const pageUrl = `${SITE_URL}/${type}/${sigungu}/${slug}`;

  const relatedGuides = await db
    .select({ slug: contents.slug, title: contents.title })
    .from(contents)
    .where(and(publicContentCondition("guide"), eq(contents.category, categoryId)))
    .orderBy(desc(contents.publishedAt))
    .limit(3);

  const eligibility = evaluateDetailTarget(target, categoryId);
  const collectionLabel = collectedDateLabel(business.lastSyncedAt);
  const syncedAt = collectionLabel === "확인되지 않음" ? null : collectionLabel;
  const staleAsOf = syncedAt && classifyListing(1, syncedAt).stale ? syncedAt : null;
  const schema = localBusinessSchema({ business, canonicalUrl: pageUrl });
  const breadcrumb = breadcrumbSchema([
    { name: "홈", url: SITE_URL },
    ...(sidoName && region.sidoSlug
      ? [{ name: `${sidoName} 정보`, url: `${SITE_URL}/sido/${region.sidoSlug}` }]
      : []),
    { name: `${locationName} ${typeLabel}`, url: `${SITE_URL}/${sigungu}/${type}` },
    { name: business.name, url: `${SITE_URL}/${type}/${sigungu}/${slug}` },
  ]);

  const kakaoMapUrl = `https://map.kakao.com/?q=${encodeURIComponent((business.address ?? business.name) + " " + typeLabel)}`;
  const naverMapUrl = `https://map.naver.com/p/search/${encodeURIComponent(business.name + " " + (business.addressSigungu ?? ""))}`;

  return (
    <AdPolicyProvider category={categoryId}>
      <BusinessViewTracker type={type} name={business.name} sigungu={locationName} />
      {eligibility.structuredDataEligible && (
        <>
          <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }} />
          <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumb) }} />
        </>
      )}
      <main
        className="max-w-3xl mx-auto px-4 py-10"
        {...(eligibility.adEligible ? adsPolicyAttrs(categoryId) : { "data-ads-policy": "block" })}
      >
        {/* 브레드크럼 */}
        <nav
          className="text-xs text-[var(--brand-text-secondary)] mb-6 flex items-center gap-1.5 flex-wrap"
          aria-label="breadcrumb"
        >
          <Link href="/" className="hover:text-[var(--brand-accent)] transition-colors">홈</Link>
          {sidoName && region.sidoSlug && (
            <>
              <span aria-hidden="true">›</span>
              <Link
                href={`/sido/${region.sidoSlug}`}
                className="hover:text-[var(--brand-accent)] transition-colors"
              >
                {sidoName}
              </Link>
            </>
          )}
          <span aria-hidden="true">›</span>
          <Link
            href={`/${sigungu}/${type}`}
            className="hover:text-[var(--brand-accent)] transition-colors"
          >
            {locationName} {typeLabel}
          </Link>
          <span aria-hidden="true">›</span>
          <span className="text-[var(--brand-text)] truncate max-w-[200px]" aria-current="page">
            {business.name}
          </span>
        </nav>

        {/* ⛔ 동물병원 페이지에 진료과목/진료 동물 종 자동 생성 절대 금지 */}
        <header className="mb-6">
          <div className="flex items-center gap-2 mb-2">
            <span
              className="text-2xl"
              role="img"
              aria-label={typeLabel}
            >
              {typeEmoji}
            </span>
            <span className="px-2.5 py-0.5 rounded-full bg-[var(--brand-border)] text-xs font-semibold text-[var(--brand-text-secondary)]">
              {typeLabel}
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-[var(--brand-text)] mb-1 tracking-tight" data-speakable>
            {business.name}
          </h1>
          <p className="text-sm text-[var(--brand-text-secondary)]">
            {locationName}{sidoName ? ` · ${sidoName}` : ""}
          </p>
        </header>

        {statusNotice && (
          <p className="mb-4 rounded-xl bg-amber-50 px-4 py-3 text-xs text-amber-900" role="note">
            {statusNotice}
          </p>
        )}

        <YmylDisclaimer categoryId={categoryId} />

        {/* 기본 정보 카드 */}
        <section
          className="bg-[var(--brand-border)] rounded-2xl p-5 mb-6"
          aria-label="기본 정보"
        >
          <h2 className="font-bold text-[var(--brand-text)] mb-4 text-sm uppercase tracking-wide">
            기본 정보
          </h2>
          <dl className="space-y-3 text-sm">
            {business.address && (
              <div className="flex gap-3">
                <dt className="text-[var(--brand-text-secondary)] w-16 shrink-0 font-medium">주소</dt>
                <dd className="text-[var(--brand-text)] word-break-keep leading-relaxed">
                  {business.address}
                  {getAddressRegionConsistency(business.address, locationName) === "mismatch" && (
                    <span className="block text-xs text-amber-700 mt-1">
                      표시 주소가 이 지역 분류와 달라 공공데이터 원본 확인이 필요합니다.
                    </span>
                  )}
                </dd>
              </div>
            )}
            <BusinessContactLinks
              businessName={business.name}
              businessType={type}
              phone={business.phone}
              kakaoMapUrl={kakaoMapUrl}
              naverMapUrl={naverMapUrl}
              hasAddress={!!business.address}
            />
            {business.licenseDate && (
              <div className="flex gap-3">
                <dt className="text-[var(--brand-text-secondary)] w-16 shrink-0 font-medium">허가일</dt>
                <dd className="text-[var(--brand-text)]">{business.licenseDate}</dd>
              </div>
            )}
            <div className="flex gap-3">
              <dt className="text-[var(--brand-text-secondary)] w-16 shrink-0 font-medium">출처</dt>
              <dd className="text-[var(--brand-text-secondary)] text-xs">{sourceProvider(business.source)}</dd>
            </div>
            <div className="flex gap-3">
              <dt className="text-[var(--brand-text-secondary)] w-16 shrink-0 font-medium">수집일</dt>
              <dd className="text-[var(--brand-text-secondary)] text-xs">{collectionLabel}</dd>
            </div>
          </dl>
          <p className="mt-4 text-xs text-[var(--brand-text-secondary)]">주소와 연락처는 수집한 기록입니다. 수집일은 실제 영업을 확인한 날짜가 아닙니다. 방문 전 업체에 현재 주소·영업시간을 확인해 주세요.</p>

        </section>

        {/* 지역 현황 */}
        <section
          className="border border-[var(--brand-border)] rounded-xl p-4 mb-6 text-sm"
          aria-label="지역 현황"
        >
          <h2 className="font-semibold text-[var(--brand-text)] mb-1.5">
            📊 {locationName} 지역 현황
          </h2>
          <p className="text-[var(--brand-text-secondary)]">
            {regionCountSentence(type, locationName, typeLabel, sameTypeCount?.count ?? 0, staleAsOf)}
          </p>
          <Link
            href={`/${sigungu}/${type}`}
            className="text-xs text-[var(--brand-accent)] hover:underline mt-1.5 inline-block font-semibold"
          >
            {locationName} {typeLabel} 전체 목록 보기 →
          </Link>
        </section>

        {/* 인근 시설 */}
        {nearby.length > 0 && (
          <section className="mb-8" aria-label="인근 시설">
            <h2 className="text-base font-bold text-[var(--brand-text)] mb-3">
              📍 인근 시설
            </h2>
            <ul className="space-y-2">
              {nearby.map((b) => (
                <li key={b.id}>
                  <Link
                    href={`/${b.type}/${sigungu}/${encodeURIComponent(b.name)}`}
                    className="flex justify-between items-center p-3.5 rounded-xl border border-[var(--brand-border)] hover:border-[var(--brand-accent)] text-sm transition-all group"
                  >
                    <span className="font-medium text-[var(--brand-text)] group-hover:text-[var(--brand-accent)] transition-colors">
                      {b.name}
                    </span>
                    <span className="text-xs text-[var(--brand-text-secondary)] shrink-0 ml-2">
                      {TYPE_EMOJI[b.type] ?? ""} {TYPE_LABEL[b.type] ?? b.type}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {relatedGuides.length > 0 && (
          <aside className="mb-8 pt-6 border-t border-[var(--brand-border)]" aria-label="관련 가이드">
            <h2 className="text-base font-bold text-[var(--brand-text)] mb-3">📖 관련 가이드</h2>
            <ul className="space-y-2">
              {relatedGuides.map((g) => (
                <li key={g.slug}>
                  <Link
                    href={`/guide/${g.slug}`}
                    className="block p-3 rounded-xl border border-[var(--brand-border)] hover:border-[var(--brand-accent)] hover:text-[var(--brand-accent)] transition-colors text-sm font-medium"
                  >
                    {g.title}
                  </Link>
                </li>
              ))}
            </ul>
          </aside>
        )}

        <CategoryCta categoryId={categoryId} className="mb-8" />

        <AdSlot adType="adsense" format="rectangle" className="mb-8" />

        <DataCoverage business={business} syncedAt={business.lastSyncedAt} />
        <VisitQuestions type={type} />

        <div className="mb-8 pt-2">
          <ShareButtons url={pageUrl} title={`${business.name} ${typeLabel} | 펫지기`} />
        </div>

        <p className="text-xs text-[var(--brand-text-secondary)]">
          마지막 수집일: {collectedDateLabel(business.lastSyncedAt)}
          &nbsp;·&nbsp;
          <Link href={`/${sigungu}/${type}`} className="hover:text-[var(--brand-accent)]">
            {locationName} {typeLabel} 목록
          </Link>
        </p>
      </main>
    </AdPolicyProvider>
  );
}

export const generateMetadata = measuredRoute("business-detail", "metadata", generateMetadataImpl);
export default measuredRoute("business-detail", "page", BusinessDetailPage);
