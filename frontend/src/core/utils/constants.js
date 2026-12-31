/* WorldEngine 前端常量 */

export {
  CHAPTER_MESSAGE_SIZE,
  CHAPTER_TURN_SIZE,
  resolveChapterMessageSize,
} from '../../../../shared/chapter-constants.mjs';

export {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_ATTACHMENT_SIZE_MB,
  RESTART_INTERRUPTED_ERROR,
} from '../../../../shared/runtime-constants.mjs';

export {
  SAMPLING_PARAMS,
  SAMPLING_PARAM_KEYS,
  getSupportedSamplingParams,
  normalizeSamplingValue,
  parseSamplingOverrides,
} from '../../../../shared/sampling-params.mjs';
