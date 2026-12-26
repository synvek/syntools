import { useTranslation } from 'react-i18next';
import { normalizeLang } from '@/core/i18n';
import { seoLangOf } from '@/core/seo/copy';
import { getToolGuide } from '@/core/seo/toolGuides';
import type { ToolGuideId } from '@/core/seo/toolGuideIds';

/**
 * Visible on-page companion of the prerendered guide in `toolGuides.ts`.
 *
 * Rendered lazily below the tool and related links for the guided AI tools. Keeping it in DOM
 * (not collapsed) means the features, how-to steps and FAQ indexed from the static HTML stay
 * visible after React mounts, matching the `HowTo` / `FAQPage` JSON-LD.
 */
export default function ToolGuide({ toolId }: { toolId: ToolGuideId }) {
  const { i18n } = useTranslation();
  const lang = normalizeLang(i18n.resolvedLanguage ?? 'en') ?? 'en';
  const guide = getToolGuide(toolId, seoLangOf(lang));
  if (!guide) return null;

  return (
    <section
      aria-label={guide.featuresHeading}
      className="mt-8 space-y-6 rounded-lg border border-gray-200 bg-gray-50 p-4 text-sm leading-6 text-gray-700 dark:border-gray-800 dark:bg-gray-900/60 dark:text-gray-300"
    >
      <div>
        <h2
          id="guide-features"
          className="text-base font-semibold text-gray-900 dark:text-gray-100"
        >
          {guide.featuresHeading}
        </h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          {guide.features.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </div>
      <div>
        <h2 id="guide-how-to" className="text-base font-semibold text-gray-900 dark:text-gray-100">
          {guide.howToHeading}
        </h2>
        <ol className="mt-2 list-decimal space-y-1 pl-5">
          {guide.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </div>
      <div>
        <h2 id="guide-faq" className="text-base font-semibold text-gray-900 dark:text-gray-100">
          {guide.faqHeading}
        </h2>
        <dl className="mt-2 space-y-3">
          {guide.faq.map((item) => (
            <div key={item.question}>
              <dt className="font-medium text-gray-900 dark:text-gray-100">{item.question}</dt>
              <dd className="mt-1 text-gray-600 dark:text-gray-400">{item.answer}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
