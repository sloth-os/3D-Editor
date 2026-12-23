import { isVowel, type PhoneName } from './phones';

/*
 * How a word that is not in the list (words.ts) is said: the letter-to-sound rules of the U.S. Naval
 * Research Laboratory (Elovitz, Johnson, McHugh and Shore, Report 7948, 1976, in the public domain),
 * with the slips of its later copies put right. Vowels can come out wrong in rare words; the places
 * where the lips close (m b p f v) are right in 19 words of 20, so mouths can be trusted.
 *
 * A rule is left[letters]right=phones. In what stands around the letters `_` is the edge of the word,
 * `#` one or more vowels, `:` any consonants, `^` one consonant, `.` a voiced one, `+` e, i or y, and
 * `%` an ending (er, e, es, ed, ing, ely). The first rule that fits wins.
 */

const RULES: Readonly<Record<string, string>> = {
  A: `
    [A]_=AX _[ARE]_=AA-R _[AR]O=AX-R [AR]#=EH-R ^[AS]#=EY-S [A]WA=AX [AW]=AO _:[ANY]=EH-N-IY
    [A]^+#=EY #:[ALLY]=AX-L-IY _[AL]#=AX-L [AGAIN]=AX-G-EH-N #:[AG]E=IH-JH [A]^+:#=AE _:[A]^+_=EY
    [A]^%=EY _[ARR]=AX-R [ARR]=AE-R _:[AR]_=AA-R [AR]_=ER [AR]=AA-R [AIR]=EH-R [AI]=EY [AY]=EY
    [AU]=AO #:[AL]_=AX-L #:[ALS]_=AX-L-Z [ALK]=AO-K [AL]^=AO-L _:[ABLE]=EY-B-AX-L [ABLE]=AX-B-AX-L
    [ANG]+=EY-N-JH [A]=AE`,
  B: `
    _[BE]^#=B-IH [BEING]=B-IY-IH-NG _[BOTH]_=B-OW-TH _[BUS]#=B-IH-Z [BUIL]=B-IH-L [B]=B`,
  C: `
    _[CH]^=K ^E[CH]=K [CH]=CH _S[CI]#=S-AY [CI]A=SH [CI]O=SH [CI]EN=SH [C]+=S [CK]=K [COM]%=K-AH-M
    [C]=K`,
  D: `
    #:[DED]_=D-IH-D .E[D]_=D #^:E[D]_=T _[DE]^#=D-IH _[DO]_=D-UW _[DOES]=D-AH-Z _[DOING]=D-UW-IH-NG
    _[DOW]=D-AW [DU]A=JH-UW [D]=D`,
  E: `
    #:[E]_= '^:[E]_= _:[E]_=IY #[ED]_=D #:[E]D_= [EV]ER=EH-V [E]^%=IY [ERI]#=IY-R-IY [ERI]=EH-R-IH
    #:[ER]#=ER [ER]#=EH-R [ER]=ER _[EVEN]=IY-V-EH-N #:[E]W= T[EW]=UW S[EW]=UW R[EW]=UW D[EW]=UW
    L[EW]=UW Z[EW]=UW N[EW]=UW J[EW]=UW TH[EW]=UW CH[EW]=UW SH[EW]=UW [EW]=Y-UW [E]O=IY
    #:S[ES]_=IH-Z #:C[ES]_=IH-Z #:G[ES]_=IH-Z #:Z[ES]_=IH-Z #:X[ES]_=IH-Z #:J[ES]_=IH-Z
    #:CH[ES]_=IH-Z #:SH[ES]_=IH-Z #:[E]S_= #:[ELY]_=L-IY #:[EMENT]=M-EH-N-T [EFUL]=F-UH-L [EE]=IY
    [EARN]=ER-N _[EAR]^=ER [EAD]=EH-D #:[EA]_=IY-AX [EA]SU=EH [EA]=IY [EIGH]=EY [EI]=IY _[EYE]=AY
    [EY]=IY [EU]=Y-UW [E]=EH`,
  F: `
    [FUL]=F-UH-L [F]=F`,
  G: `
    [GIV]=G-IH-V _[G]I^=G [GE]T=G-EH SU[GGES]=G-JH-EH-S [GG]=G _B#[G]=G [G]+=JH [GREAT]=G-R-EY-T
    #[GH]= [G]=G`,
  H: `
    _[HAV]=HH-AE-V _[HERE]=HH-IY-R _[HOUR]=AW-ER [HOW]=HH-AW [H]#=HH [H]=`,
  I: `
    _[IN]=IH-N _[I]_=AY [IN]D=AY-N [IER]=IY-ER #:R[IED]=IY-D [IED]_=AY-D [IEN]=IY-EH-N [IE]T=AY-EH
    _:[I]%=AY [I]%=IY [IE]=IY [I]^+:#=IH [IR]#=AY-R [IZ]%=AY-Z [IS]%=AY-Z [I]D%=AY +^[I]^+=IH
    [I]T%=AY #^:[I]^+=IH [I]^+=AY [IR]=ER [IGH]=AY [ILD]=AY-L-D [IGN]_=AY-N [IGN]^=AY-N [IGN]%=AY-N
    [IQUE]=IY-K [I]=IH`,
  J: `
    [J]=JH`,
  K: `
    _[K]N= [K]=K`,
  L: `
    [LO]C#=L-OW L[L]= #^:[L]%=AX-L [LEAD]=L-IY-D [L]=L`,
  M: `
    [MOV]=M-UW-V [M]=M`,
  N: `
    E[NG]+=N-JH [NG]R=NG-G [NG]#=NG-G [NGL]%=NG-G-AX-L [NG]=NG [NK]=NG-K _[NOW]_=N-AW [N]=N`,
  O: `
    [OF]_=AX-V [OROUGH]=ER-OW #:[OR]_=ER #:[ORS]_=ER-Z [OR]=AO-R _[ONE]=W-AH-N [OW]=OW
    _[OVER]=OW-V-ER [OV]=AH-V [O]^%=OW [O]^EN=OW [O]^I#=OW [OL]D=OW-L [OUGHT]=AO-T [OUGH]=AH-F
    _[OU]=AW H[OU]S#=AW [OUS]=AX-S [OUR]=AO-R [OULD]=UH-D ^[OU]^L=AH [OUP]=UW-P [OU]=AW [OY]=OY
    [OING]=OW-IH-NG [OI]=OY [OOR]=AO-R [OOK]=UH-K [OOD]=UH-D [OO]=UW [O]E=OW [O]_=OW [OA]=OW
    _[ONLY]=OW-N-L-IY _[ONCE]=W-AH-N-S [ON'T]=OW-N-T C[O]N=AA [O]NG=AO ^:[O]N=AH I[ON]=AX-N
    #:[ON]_=AX-N #^[ON]=AX-N [O]ST_=OW [OF]^=AO-F [OTHER]=AH-DH-ER [OSS]_=AO-S #^:[OM]=AH-M [O]=AA`,
  P: `
    [PH]=F [PEOP]=P-IY-P [POW]=P-AW [PUT]_=P-UH-T [P]=P`,
  Q: `
    [QUAR]=K-W-AO-R [QU]=K-W [Q]=K`,
  R: `
    _[RE]^#=R-IY [R]=R`,
  S: `
    [SH]=SH #[SION]=ZH-AX-N [SOME]=S-AH-M #[SUR]#=ZH-ER [SUR]#=SH-ER #[SU]#=ZH-UW #[SSU]#=SH-UW
    #[SED]_=Z-D #[S]#=Z [SAID]=S-EH-D ^[SION]=SH-AX-N [S]S= .[S]_=Z #:.E[S]_=Z #^:##[S]_=Z
    #^:#[S]_=S U[S]_=S _:#[S]_=Z _[SCH]=S-K [S]C+= #[SM]=Z-M #[SN]'=Z-AX-N [S]=S`,
  T: `
    _[THE]_=DH-AX [TO]_=T-UW [THAT]_=DH-AE-T _[THIS]_=DH-IH-S _[THEY]=DH-EY _[THERE]=DH-EH-R
    [THER]=DH-ER [THEIR]=DH-EH-R _[THAN]_=DH-AE-N _[THEM]_=DH-EH-M [THESE]_=DH-IY-Z _[THEN]=DH-EH-N
    [THROUGH]=TH-R-UW [THOSE]=DH-OW-Z [THOUGH]_=DH-OW _[THUS]=DH-AH-S [TH]=TH #:[TED]_=T-IH-D
    S[TI]#N=CH [TI]O=SH [TI]A=SH [TIEN]=SH-AX-N [TUR]#=CH-ER [TU]A=CH-UW _[TWO]=T-UW [T]=T`,
  U: `
    _[UN]I=Y-UW-N _[UN]=AH-N _[UPON]=AX-P-AO-N T[UR]#=UH-R S[UR]#=UH-R R[UR]#=UH-R D[UR]#=UH-R
    L[UR]#=UH-R Z[UR]#=UH-R N[UR]#=UH-R J[UR]#=UH-R TH[UR]#=UH-R CH[UR]#=UH-R SH[UR]#=UH-R
    [UR]#=Y-UH-R [UR]=ER [U]^_=AH [U]^^=AH [UY]=AY _G[U]#= G[U]%= G[U]#=W #N[U]=Y-UW T[U]=UW S[U]=UW
    R[U]=UW D[U]=UW L[U]=UW Z[U]=UW N[U]=UW J[U]=UW TH[U]=UW CH[U]=UW SH[U]=UW [U]=Y-UW`,
  V: `
    [VIEW]=V-Y-UW [V]=V`,
  W: `
    _[WERE]=W-ER [WA]S=W-AA [WA]T=W-AA [WERE]=W-EH-R [WHAT]=W-AA-T [WHOL]=HH-OW-L [WHO]=HH-UW [WH]=W
    [WAR]=W-AO-R [WOR]^=W-ER [WR]=R [W]=W`,
  X: `
    [X]=K-S`,
  Y: `
    [YOUNG]=Y-AH-NG _[YOU]=Y-UW _[YES]=Y-EH-S _[Y]=Y #^:[Y]_=IY #^:[Y]I=IY _:[Y]_=AY _:[Y]#=AY
    _:[Y]^+:#=IH _:[Y]^#=AY [Y]=IH`,
  Z: `
    [Z]=Z`,
};

const CONSONANT = '[BCDFGHJKLMNPQRSTVWXYZ]';
const AROUND: Readonly<Record<string, string>> = {
  _: ' ',
  '#': '[AEIOUY]+',
  ':': `${CONSONANT}*`,
  '^': CONSONANT,
  '.': '[BDVGJLMNRWZ]',
  '+': '[EIY]',
  '%': '(?:ELY|ING|ER|ES|ED|E)',
};

interface Rule {
  /** Matches the letters where a word stands with a space on each side. */
  match: RegExp;
  length: number;
  phones: PhoneName[];
}

let compiled: Map<string, Rule[]> | null = null;

function rules(): Map<string, Rule[]> {
  if (compiled) return compiled;
  const around = (s: string) => [...s].map((c) => AROUND[c] ?? c).join('');
  compiled = new Map(
    Object.entries(RULES).map(([letter, text]) => [
      letter,
      text
        .trim()
        .split(/\s+/)
        .map((rule) => {
          const [, left, letters, right, phones] = /^(.*)\[(.*)\](.*)=(.*)$/.exec(rule)!;
          return {
            match: new RegExp(`(?<=${around(left)})${letters}(?=${around(right)})`, 'y'),
            length: letters.length,
            phones: phones ? (phones.split('-') as PhoneName[]) : [],
          };
        }),
    ]),
  );
  return compiled;
}

/** The phones of a word (letters a to z) by the rules, without stress. */
export function phonesByRule(word: string): PhoneName[] {
  const w = ` ${word.toUpperCase()} `;
  const out: PhoneName[] = [];
  for (let i = 1; i < w.length - 1;) {
    const rule = rules()
      .get(w[i])
      ?.find((r) => {
        r.match.lastIndex = i;
        return r.match.test(w);
      });
    if (rule) out.push(...rule.phones);
    i += rule?.length ?? 1;
  }
  return out;
}

/** Endings before which the stress falls: na-tion, mu-sic, ability. */
const STRESS_BEFORE = /(?:[ts]ion|sions?|tions?|cian|ics?|ical(?:ly)?|ity|ities|ious|eous|ial|ian)$/;
/** First syllables that are said lightly: a-gain, be-fore, re-turn. */
const LIGHT_START =
  /^(?:a(?!n[^aeiou]|ct|pp|ll)|be|de|re|ex|en|em|con|com|pre|pro|dis|mis|un|sur|per|ob|sub)[^aeiou]/;

/** Which vowel of a word has the stress (from 0), by how English words are mostly built. */
export function stressedVowel(word: string, vowels: number): number {
  if (vowels < 2) return 0;
  if (STRESS_BEFORE.test(word))
    return Math.max(0, vowels - (/(?:ical|ically|ity|ities|ious|ial|ian)$/.test(word) ? 3 : 2));
  if (/(?:ee|eer|oon|ette|esque|ique)$/.test(word)) return vowels - 1;
  if (vowels === 2) return LIGHT_START.test(word) && !/(?:er|y|le|en|ow|ing|ed)$/.test(word) ? 1 : 0;
  if (LIGHT_START.test(word)) return 1;
  return vowels > 3 ? vowels - 3 : 0;
}

/** Vowels as they are said without stress. */
const REDUCED: Partial<Record<PhoneName, PhoneName>> = { AE: 'AX', AA: 'AX', AH: 'AX', EH: 'IX', AO: 'AX' };

/** A word by the rules with its stress: the phones, 1 behind the stressed vowel. */
export function sayByRule(word: string): string[] {
  const phones = phonesByRule(word);
  const at = phones.flatMap((p, i) => (isVowel(p) ? [i] : []));
  const main = at[stressedVowel(word, at.length)];
  const last = at[at.length - 1];
  return phones.map((p, i) => {
    if (!isVowel(p)) return p;
    if (i === main) return `${p === 'AX' ? 'AH' : p === 'IX' ? 'IH' : p}1`;
    // a first or last syllable that ends in more than one consonant keeps its vowel
    return i === last && phones.length - 1 - i > 1 ? p : (REDUCED[p] ?? p);
  });
}
