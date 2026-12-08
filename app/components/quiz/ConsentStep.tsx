import { getClientConsent } from "../../lib/consent/client-config";
import styles from "../../styles/quiz.module.css";

interface ConsentStepProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}

export function ConsentStep({ checked, onCheckedChange, disabled = false }: ConsentStepProps) {
  return (
    <div className={styles.quizContainer__contact}>
      <h2 className={styles.questionCategory__title}>Informed consent</h2>
      <p className={styles.quizContainer__subtitle}>
        Please read the following sections and confirm before you submit.
      </p>

      {/* Consent HTML comes from the hidden Shopify page, already sanitized server-side by
          sanitizeConsentHtml (allowlist) before it is injected into AlleDropsQuizConfig. */}
      <div
        className={styles.quizContainer__scrollBox}
        dangerouslySetInnerHTML={{ __html: getClientConsent().html }}
      />

      <div className={styles.quizContainer__consent}>
        <label className={styles.quizContainer__consentLabel}>
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => onCheckedChange(e.target.checked)}
            disabled={disabled}
          />
          <span>I have read and understand the information above.</span>
        </label>
      </div>
    </div>
  );
}
