module AccessTagKernel

import AccessTagCore

%default total

export
gradePdfUa : Bits32 -> String
gradePdfUa mask = gradePdfUaBits mask

export
gradeRemediationDelta : Bits32 -> Bits32 -> String
gradeRemediationDelta beforeMask afterMask = gradeRemediationDeltaBits beforeMask afterMask
