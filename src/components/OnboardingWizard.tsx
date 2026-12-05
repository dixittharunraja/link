import React, { useId, useRef, useState } from 'react';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { toast } from '../utils/toast';
import { t, type MessageKey } from '../i18n';
import '../i18n/en/onboarding';
import './tabs/onboarding.css';

interface OnboardingWizardProps {
  isMobile: boolean;
  mobilePermissions: Record<string, string>;
  onRequestPermission: (key: string) => Promise<void>;
  onComplete: () => void;
}

/** One screen of the wizard. A step with a heading is shown numbered by its place in the list. */
interface WizardStep {
  heading?: MessageKey;
  text: MessageKey;
  button: MessageKey;
  permissionKey: string | null;
}

/** A permission step: its strings are keyed by the permission it asks for. */
const permissionStep = (key: string, heading: MessageKey, text: MessageKey, button: MessageKey): WizardStep => ({
  heading, text, button, permissionKey: key,
});

const DONE_STEP: WizardStep = { text: 'onboarding.done.text', button: 'onboarding.done.button', permissionKey: null };

const DESKTOP_STEPS: WizardStep[] = [
  { text: 'onboarding.desktop1.text', button: 'onboarding.desktop1.button', permissionKey: null },
  { heading: 'onboarding.desktop2.heading', text: 'onboarding.desktop2.text', button: 'onboarding.desktop2.button', permissionKey: null },
  { heading: 'onboarding.desktop3.heading', text: 'onboarding.desktop3.text', button: 'onboarding.desktop3.button', permissionKey: null },
  DONE_STEP,
];

// Setup asks only for what Link's core needs on a phone or TV: the persistent notification that keeps its
// background connection alive. Every other sensitive permission (files, calls, contacts, location, microphone,
// accessibility, overlay, battery) is asked for in context, with an explanation, the first time the user turns
// on the feature that needs it (utils/permissionPrompt.ts), or from Settings → Permissions. The same steps
// serve the TV, whose remote reaches every button.
const MOBILE_STEPS: WizardStep[] = [
  { text: 'onboarding.phone1.text', button: 'onboarding.phone1.button', permissionKey: null },
  permissionStep('notificationsSend', 'onboarding.notificationsSend.heading', 'onboarding.notificationsSend.text', 'onboarding.notificationsSend.button'),
  { heading: 'onboarding.inContext.heading', text: 'onboarding.inContext.text', button: 'onboarding.inContext.button', permissionKey: null },
  DONE_STEP,
];

/**
 * The first-run wizard: a modal dialog (focus kept inside it) whose text is a polite live region, so each
 * new step is read out while focus stays on the main button.
 */
const OnboardingWizard: React.FC<OnboardingWizardProps> = ({
  isMobile,
  mobilePermissions: _mobilePermissions,
  onRequestPermission,
  onComplete,
}) => {
  const [step, setStep] = useState(1);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  useDialogFocus(dialogRef);

  const steps = isMobile ? MOBILE_STEPS : DESKTOP_STEPS;
  const currentStepInfo = steps[step - 1];

  const advanceStep = () => {
    if (step < steps.length) {
      setStep(step + 1);
    } else {
      onComplete();
    }
  };

  const handleNext = async () => {
    if (currentStepInfo.permissionKey) {
      try {
        await onRequestPermission(currentStepInfo.permissionKey);
      } catch {
        // The wizard still moves on; the permission can be granted later from Settings.
        toast.error(t('onboarding.requestFailed'));
      }
    }
    advanceStep();
  };

  return (
    <div id="onboardingWizard" className="modal">
      <div
        ref={dialogRef}
        className="modal-content tab-onb-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby="onboarding-text"
        tabIndex={-1}
      >
        <h2 id={titleId} className="tab-onb-title">{t('onboarding.title')}</h2>

        <div className="onboarding-step-indicator tab-onb-steps">
          <span className="sr-only">{t('onboarding.stepOf', { step, count: steps.length })}</span>
          {steps.map((_, idx) => (
            <div
              key={idx}
              aria-hidden="true"
              className={`step-dot ${idx < step ? 'active' : ''}`}
            ></div>
          ))}
        </div>

        <div id="onboarding-text" className="tab-onb-text" aria-live="polite">
          {currentStepInfo.heading && <><strong>{t('onboarding.numbered', { number: step - 1, heading: t(currentStepInfo.heading) })}</strong>{' '}</>}
          {t(currentStepInfo.text)}
        </div>

        <div className="tab-onb-actions">
          <button type="button" className="onboarding-btn" id="onboarding-next-btn" onClick={handleNext}>
            {t(currentStepInfo.button)}
          </button>

          {currentStepInfo.permissionKey && (
            <button
              type="button"
              className="onboarding-btn-skip"
              onClick={advanceStep}
            >
              {t('onboarding.skip')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default OnboardingWizard;
