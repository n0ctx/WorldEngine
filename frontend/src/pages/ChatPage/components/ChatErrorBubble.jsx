import { AnimatePresence, motion } from 'framer-motion';
import { IconRotateCcw } from '../../../components/ui/icons.jsx';
import Button from '../../../components/ui/Button.jsx';
import CharacterSeal from '../../../components/chat/CharacterSeal.jsx';
import RegenerationOriginals from '../../../components/chat/RegenerationOriginals.jsx';
import GenerationErrorText from '../../../components/chat/GenerationErrorText.jsx';

import { useMotion } from '../../../core/hooks/useMotion.js';

export default function ChatErrorBubble({ character, errorBubble, generating, onRetry }) {
  const motionPrefs = useMotion();
  return (
    <AnimatePresence>
      {errorBubble && !generating && (
        <motion.div
          key="error-bubble"
          variants={motionPrefs.variant('enter')}
          initial="hidden"
          animate="visible"
          exit="exit"
          transition={motionPrefs.transition('enter')}
          className="px-4 pb-2 shrink-0"
        >
          <div className="max-w-[800px] mx-auto">
            <div className="flex items-start gap-3">
              <CharacterSeal character={character} size={24} />
              <div className="flex flex-col gap-1 max-w-[75%]">
                <span className="we-type-caption text-[var(--we-color-text-faint)]">{character?.name}</span>
                <RegenerationOriginals originals={errorBubble.originals} />
                {errorBubble.partialContent && (
                  <div className="px-4 py-3 rounded-[var(--we-radius-lg)] rounded-tl-[var(--we-radius-xs)] bg-[var(--we-color-bg-surface)] border border-[var(--we-color-border-default)] text-[var(--we-color-text-secondary)] we-type-body whitespace-pre-wrap">
                    {errorBubble.partialContent}
                  </div>
                )}
                <div className="flex items-center gap-2 mt-1">
                  <GenerationErrorText
                    errorMsg={errorBubble.errorMsg}
                    className="we-type-caption px-2 py-1 rounded-[var(--we-radius-full)] bg-[var(--we-color-accent-bg)] text-[var(--we-color-status-danger)] border border-[var(--we-color-border-focus)]"
                  />
                  <Button variant="secondary" size="sm" onClick={onRetry}>
                    <IconRotateCcw size={16} />
                    重新生成
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
