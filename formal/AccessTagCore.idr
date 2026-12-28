module AccessTagCore

import Data.Bits
import Decidable.Equality

%default total

hasBit : Bits32 -> Bits32 -> Bool
hasBit mask flag = (mask .&. flag) /= 0

bitWeight : Bits32 -> Bits32 -> Integer -> Integer
bitWeight mask flag w = if hasBit mask flag then w else 0

bitCount : Bits32 -> Bits32 -> Integer
bitCount mask flag = if hasBit mask flag then 1 else 0

public export
clauseScore : Bits32 -> Integer
clauseScore m =
  bitWeight m 1 14
    + bitWeight m 2 15
    + bitWeight m 4 10
    + bitWeight m 8 10
    + bitWeight m 16 10
    + bitWeight m 32 7
    + bitWeight m 64 12
    + bitWeight m 128 10
    + bitWeight m 256 6
    + bitWeight m 512 6

public export
passedCount : Bits32 -> Integer
passedCount m =
  bitCount m 1
    + bitCount m 2
    + bitCount m 4
    + bitCount m 8
    + bitCount m 16
    + bitCount m 32
    + bitCount m 64
    + bitCount m 128
    + bitCount m 256
    + bitCount m 512

public export
criticalClausesOk : Bits32 -> Bool
criticalClausesOk m = (m .&. 143) == 143

public export
data PdfUaProof : (mask : Bits32) -> (score : Integer) -> (critOk : Bool) -> Type where
  PdfUaInvalidMask :
    (0 bad : (mask >= 1024) = True) ->
    PdfUaProof mask score critOk
  PdfUaPass :
    (0 valid : (mask >= 1024) = False) ->
    (0 ge90 : (score >= 90) = True) ->
    (0 crit : critOk = True) ->
    PdfUaProof mask score critOk
  PdfUaAtRiskScore :
    (0 valid : (mask >= 1024) = False) ->
    (0 ge60 : (score >= 60) = True) ->
    (0 lt90 : (score >= 90) = False) ->
    PdfUaProof mask score critOk
  PdfUaAtRiskCritical :
    (0 valid : (mask >= 1024) = False) ->
    (0 ge60 : (score >= 60) = True) ->
    (0 ge90 : (score >= 90) = True) ->
    (0 badCrit : critOk = False) ->
    PdfUaProof mask score critOk
  PdfUaFail :
    (0 valid : (mask >= 1024) = False) ->
    (0 lt60 : (score >= 60) = False) ->
    PdfUaProof mask score critOk

decidePdfUaVals : (mask : Bits32) -> (score : Integer) -> (critOk : Bool) -> PdfUaProof mask score critOk
decidePdfUaVals mask score critOk with (mask >= 1024) proof badMask
  decidePdfUaVals mask score critOk | True = PdfUaInvalidMask badMask
  decidePdfUaVals mask score critOk | False with (score >= 60) proof ge60
    decidePdfUaVals mask score critOk | False | False = PdfUaFail badMask ge60
    decidePdfUaVals mask score critOk | False | True with (score >= 90) proof ge90
      decidePdfUaVals mask score critOk | False | True | False = PdfUaAtRiskScore badMask ge60 ge90
      decidePdfUaVals mask score False | False | True | True = PdfUaAtRiskCritical badMask ge60 ge90 Refl
      decidePdfUaVals mask score True | False | True | True = PdfUaPass badMask ge90 Refl

public export
decidePdfUa : (mask : Bits32) -> PdfUaProof mask (clauseScore mask) (criticalClausesOk mask)
decidePdfUa mask = decidePdfUaVals mask (clauseScore mask) (criticalClausesOk mask)

statusText : PdfUaProof m s c -> String
statusText (PdfUaInvalidMask _) = "invalid_mask"
statusText (PdfUaPass _ _ _) = "pass"
statusText (PdfUaAtRiskScore _ _ _) = "at_risk"
statusText (PdfUaAtRiskCritical _ _ _ _) = "at_risk"
statusText (PdfUaFail _ _) = "fail"

boolJson : Bool -> String
boolJson True = "true"
boolJson False = "false"

public export
gradePdfUaBits : Bits32 -> String
gradePdfUaBits mask =
  let sc = clauseScore mask
      ps = passedCount mask
      fl = 10 - ps
      crit = criticalClausesOk mask
      prf = decidePdfUa mask
  in case prf of
    PdfUaInvalidMask _ =>
      "{\"status\":\"invalid_mask\",\"valid\":false,\"clause_mask\":"
        ++ show mask
        ++ ",\"proof_erased\":true,\"totality\":\"total\"}"
    _ =>
      "{\"status\":\""
        ++ statusText prf
        ++ "\",\"valid\":true,\"clause_mask\":"
        ++ show mask
        ++ ",\"score\":"
        ++ show sc
        ++ ",\"passed\":"
        ++ show ps
        ++ ",\"failed\":"
        ++ show fl
        ++ ",\"critical_ok\":"
        ++ boolJson crit
        ++ ",\"proof_erased\":true,\"totality\":\"total\"}"

public export
data DeltaProof : (beforeScore : Integer) -> (afterScore : Integer) -> (delta : Integer) -> Type where
  DeltaImproved :
    (0 eq : delta = afterScore - beforeScore) ->
    (0 pos : (delta > 0) = True) ->
    DeltaProof beforeScore afterScore delta
  DeltaUnchangedOrRegressed :
    (0 eq : delta = afterScore - beforeScore) ->
    (0 nonpos : (delta > 0) = False) ->
    DeltaProof beforeScore afterScore delta

public export
decideDelta : (b : Integer) -> (a : Integer) -> DeltaProof b a (a - b)
decideDelta b a with ((a - b) > 0) proof pos
  decideDelta b a | True = DeltaImproved Refl pos
  decideDelta b a | False = DeltaUnchangedOrRegressed Refl pos

public export
gradeRemediationDeltaBits : Bits32 -> Bits32 -> String
gradeRemediationDeltaBits beforeMask afterMask =
  if beforeMask >= 1024 || afterMask >= 1024
    then "{\"status\":\"invalid_mask\",\"valid\":false,\"proof_erased\":true,\"totality\":\"total\"}"
    else
      let bScore = clauseScore beforeMask
          aScore = clauseScore afterMask
          bSt = statusText (decidePdfUa beforeMask)
          aSt = statusText (decidePdfUa afterMask)
          delta = aScore - bScore
          improved = case decideDelta bScore aScore of
            DeltaImproved _ _ => True
            DeltaUnchangedOrRegressed _ _ => False
      in "{\"valid\":true,\"score_before\":"
        ++ show bScore
        ++ ",\"score_after\":"
        ++ show aScore
        ++ ",\"score_delta\":"
        ++ show delta
        ++ ",\"improved\":"
        ++ boolJson improved
        ++ ",\"status_before\":\""
        ++ bSt
        ++ "\",\"status_after\":\""
        ++ aSt
        ++ "\",\"proof_erased\":true,\"totality\":\"total\"}"
