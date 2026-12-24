/*
 * Words the letter-to-sound rules get wrong or say too plainly: the small words of every sentence, the
 * common irregular ones, and what people cry out. Written by hand for this project in the usual phone
 * names (phones.ts); a digit marks a stressed vowel (1 main, 2 lighter). Endings (-s, -ed, -ing, -er, -ly …)
 * are put on by text.ts, so only the word itself is here.
 */

/** Small words that are said lightly inside a sentence, and how: at its end they have their full sound. */
const LIGHT = `
a AX|EY1 / an AX N|AE1 N / the DH AX|DH IY1 / and AX N D|AE1 N D / of AX V|AH1 V / to T AX|T UW1
for F ER|F AO1 R / at AE T|AE1 T / in IH N|IH1 N / on AA N|AA1 N / or AO R|AO1 R / as AE Z|AE1 Z
is IH Z|IH1 Z / am AE M|AE1 M / are AA R|AA1 R / was W AX Z|W AH1 Z / were W ER|W ER1 / be B IY|B IY1
been B IH N|B IH1 N / has HH AE Z|HH AE1 Z / have HH AE V|HH AE1 V / had HH AE D|HH AE1 D
do D UW|D UW1 / does D AH Z|D AH1 Z / did D IH D|D IH1 D / can K AE N|K AE1 N / could K UH D|K UH1 D
would W UH D|W UH1 D / should SH UH D|SH UH1 D / will W IH L|W IH1 L / shall SH AE L|SH AE1 L
may M EY|M EY1 / might M AY T|M AY1 T / must M AH S T|M AH1 S T / but B AH T|B AH1 T
if IH F|IH1 F / than DH AE N|DH AE1 N / that DH AE T|DH AE1 T / so S OW|S OW1 / not N AA T|N AA1 T
i AY|AY1 / you Y UW|Y UW1 / he HH IY|HH IY1 / she SH IY|SH IY1 / it IH T|IH1 T / we W IY|W IY1
they DH EY|DH EY1 / me M IY|M IY1 / him HH IH M|HH IH1 M / her HH ER|HH ER1 / us AH S|AH1 S
them DH EH M|DH EH1 M / my M AY|M AY1 / your Y AO R|Y AO1 R / his HH IH Z|HH IH1 Z / its IH T S|IH1 T S
our AW ER|AW1 ER / their DH EH R|DH EH1 R / there DH EH R|DH EH1 R / from F R AH M|F R AH1 M
with W IH DH|W IH1 DH / by B AY|B AY1 / some S AH M|S AH1 M / into IH N T UW|IH1 N T UW
i'm AY M|AY1 M / i've AY V|AY1 V / i'll AY L|AY1 L / i'd AY D|AY1 D / it's IH T S|IH1 T S
you're Y AO R|Y AO1 R / we're W IY R|W IY1 R / they're DH EH R|DH EH1 R / he's HH IY Z|HH IY1 Z
she's SH IY Z|SH IY1 Z / that's DH AE T S|DH AE1 T S / there's DH EH R Z|DH EH1 R Z
you'll Y UW L|Y UW1 L / we'll W IY L|W IY1 L / he'll HH IY L|HH IY1 L / she'll SH IY L|SH IY1 L
they'll DH EY L|DH EY1 L / you've Y UW V|Y UW1 V / we've W IY V|W IY1 V / they've DH EY V|DH EY1 V
you'd Y UW D|Y UW1 D / we'd W IY D|W IY1 D / he'd HH IY D|HH IY1 D / she'd SH IY D|SH IY1 D
`;

const FULL = `
about AX B AW1 T / above AX B AH1 V / across AX K R AO1 S / afraid AX F R EY1 D / after AE1 F T ER
afternoon AE2 F T ER N UW1 N / again AX G EH1 N / against AX G EH1 N S T / ago AX G OW1 / agree AX G R IY1
air EH1 R / alarm AX L AA1 R M / alive AX L AY1 V / all AO1 L / alone AX L OW1 N / along AX L AO1 NG
already AO L R EH1 D IY / alright AO L R AY1 T / also AO1 L S OW / always AO1 L W EY Z
amazing AX M EY1 Z IX NG / angel EY1 N JH AX L / angry AE1 NG G R IY / animal AE1 N AX M AX L
another AX N AH1 DH ER / answer AE1 N S ER / any EH1 N IY / anybody EH1 N IY B AA2 D IY
anymore EH2 N IY M AO1 R / anyone EH1 N IY W AH2 N / anything EH1 N IY TH IH2 NG / anyway EH1 N IY W EY2
apple AE1 P AX L / aren't AA1 R N T / arm AA1 R M / around AX R AW1 N D / asleep AX S L IY1 P
aunt AE1 N T / away AX W EY1 / awful AO1 F AX L / awake AX W EY1 K
baby B EY1 B IY / back B AE1 K / bad B AE1 D / ball B AO1 L / balloon B AX L UW1 N / beach B IY1 CH
bear B EH1 R / beautiful B Y UW1 T IX F AX L / because B IX K AH1 Z / become B IX K AH1 M / bed B EH1 D
before B IX F AO1 R / begin B IX G IH1 N / behind B IX HH AY1 N D / believe B IX L IY1 V
below B IX L OW1 / beside B IX S AY1 D / better B EH1 T ER / between B IX T W IY1 N / beyond B IX AA1 N D
big B IH1 G / bird B ER1 D / birthday B ER1 TH D EY2 / blood B L AH1 D / blue B L UW1 / boat B OW1 T
body B AA1 D IY / book B UH1 K / both B OW1 TH / bother B AA1 DH ER / bottle B AA1 T AX L / bottom B AA1 T AX M
bought B AO1 T / bowl B OW1 L / boy B OY1 / brave B R EY1 V / bread B R EH1 D / break B R EY1 K
breakfast B R EH1 K F AX S T / breath B R EH1 TH / breathe B R IY1 DH / bridge B R IH1 JH / bright B R AY1 T
bring B R IH1 NG / broken B R OW1 K AX N / brother B R AH1 DH ER / brought B R AO1 T / build B IH1 L D
building B IH1 L D IX NG / bury B EH1 R IY / business B IH1 Z N AX S / busy B IH1 Z IY / buy B AY1
bye B AY1
call K AO1 L / came K EY1 M / can't K AE1 N T / candle K AE1 N D AX L / captain K AE1 P T AX N / car K AA1 R
careful K EH1 R F AX L / carry K AE1 R IY / castle K AE1 S AX L / catch K AE1 CH / caught K AO1 T
cause K AO1 Z / certain S ER1 T AX N / chair CH EH1 R / chance CH AE1 N S / change CH EY1 N JH
chief CH IY1 F / child CH AY1 L D / children CH IH1 L D R AX N / chocolate CH AO1 K L AX T / choose CH UW1 Z
city S IH1 T IY / climb K L AY1 M / clothes K L OW1 Z / cloud K L AW1 D / coat K OW1 T / coffee K AO1 F IY
cold K OW1 L D / color K AH1 L ER / colour K AH1 L ER / come K AH1 M / comfortable K AH1 M F T ER B AX L
company K AH1 M P AX N IY / computer K AX M P Y UW1 T ER / cookie K UH1 K IY / couldn't K UH1 D AX N T
country K AH1 N T R IY / couple K AH1 P AX L / course K AO1 R S / cousin K AH1 Z AX N / cover K AH1 V ER
crazy K R EY1 Z IY / creature K R IY1 CH ER / cry K R AY1 / curious K Y UH1 R IY AX S
dad D AE1 D / daddy D AE1 D IY / dance D AE1 N S / danger D EY1 N JH ER / dangerous D EY1 N JH ER AX S
dark D AA1 R K / darling D AA1 R L IX NG / daughter D AO1 T ER / day D EY1 / dead D EH1 D / dear D IH1 R
death D EH1 TH / decide D IX S AY1 D / deep D IY1 P / didn't D IH1 D AX N T / different D IH1 F R AX N T
difficult D IH1 F IX K AX L T / dinner D IH1 N ER / discover D IX S K AH1 V ER / doctor D AA1 K T ER
doesn't D AH1 Z AX N T / dog D AO1 G / doing D UW1 IX NG / don't D OW1 N T / done D AH1 N / door D AO1 R
doubt D AW1 T / down D AW1 N / dragon D R AE1 G AX N / dream D R IY1 M / during D UH1 R IX NG
each IY1 CH / early ER1 L IY / earth ER1 TH / easy IY1 Z IY / eat IY1 T / eight EY1 T / eighteen EY T IY1 N
eighty EY1 T IY / either IY1 DH ER / eleven IX L EH1 V AX N / else EH1 L S / empty EH1 M P T IY
end EH1 N D / enemy EH1 N AX M IY / engine EH1 N JH AX N / enough IX N AH1 F / evening IY1 V N IX NG
ever EH1 V ER / every EH1 V R IY / everybody EH1 V R IY B AA2 D IY / everyone EH1 V R IY W AH2 N
everything EH1 V R IY TH IH2 NG / everywhere EH1 V R IY W EH2 R / evil IY1 V AX L
exactly IX G Z AE1 K T L IY / excellent EH1 K S AX L AX N T / excuse IX K S K Y UW1 Z / eye AY1
face F EY1 S / fairy F EH1 R IY / family F AE1 M L IY / far F AA1 R / fast F AE1 S T / father F AA1 DH ER
favorite F EY1 V R AX T / favourite F EY1 V R AX T / fear F IH1 R / feather F EH1 DH ER / few F Y UW1
field F IY1 L D / fight F AY1 T / find F AY1 N D / fine F AY1 N / finger F IH1 NG G ER / finish F IH1 N IX SH
fire F AY1 ER / firefly F AY1 ER F L AY2 / fireflies F AY1 ER F L AY2 Z / first F ER1 S T / fish F IH1 SH
fisherman F IH1 SH ER M AX N / five F AY1 V / floor F L AO1 R / flower F L AW1 ER / fly F L AY1
follow F AA1 L OW / food F UW1 D / foot F UH1 T / forest F AO1 R AX S T / forever F ER EH1 V ER
forget F ER G EH1 T / forgot F ER G AA1 T / forgive F ER G IH1 V / forward F AO1 R W ER D / four F AO1 R
fourteen F AO R T IY1 N / fourth F AO1 R TH / friend F R EH1 N D / friendly F R EH1 N D L IY
front F R AH1 N T / full F UH1 L / funny F AH1 N IY / future F Y UW1 CH ER
game G EY1 M / garden G AA1 R D AX N / gentle JH EH1 N T AX L / get G EH1 T / ghost G OW1 S T / giant JH AY1 AX N T
gift G IH1 F T / girl G ER1 L / give G IH1 V / glass G L AE1 S / go G OW1 / god G AA1 D / going G OW1 IX NG
gold G OW1 L D / golden G OW1 L D AX N / gone G AO1 N / good G UH1 D / goodbye G UH D B AY1
goodnight G UH D N AY1 T / got G AA1 T / grandma G R AE1 N M AA2 / grandpa G R AE1 N P AA2
grandfather G R AE1 N F AA2 DH ER / grandmother G R AE1 N M AH2 DH ER / great G R EY1 T / ground G R AW1 N D
group G R UW1 P / grow G R OW1 / guard G AA1 R D / guess G EH1 S / guide G AY1 D / guy G AY1
half HH AE1 F / hand HH AE1 N D / happen HH AE1 P AX N / happy HH AE1 P IY / harbor HH AA1 R B ER
harbour HH AA1 R B ER / hard HH AA1 R D / hasn't HH AE1 Z AX N T / haven't HH AE1 V AX N T / head HH EH1 D
hear HH IH1 R / heard HH ER1 D / heart HH AA1 R T / heaven HH EH1 V AX N / heavy HH EH1 V IY
hello HH AX L OW1 / help HH EH1 L P / here HH IH1 R / hero HH IH1 R OW / herself HH ER S EH1 L F
high HH AY1 / himself HH IH M S EH1 L F / hold HH OW1 L D / hole HH OW1 L / holiday HH AA1 L AX D EY2
home HH OW1 M / honest AA1 N AX S T / honey HH AH1 N IY / hope HH OW1 P / horse HH AO1 R S / hour AW1 ER
house HH AW1 S / how HH AW1 / huge HH Y UW1 JH / human HH Y UW1 M AX N / hundred HH AH1 N D R AX D
hungry HH AH1 NG G R IY / hurry HH ER1 IY / hurt HH ER1 T / husband HH AH1 Z B AX N D
ice AY1 S / idea AY D IY1 AX / imagine IX M AE1 JH AX N / important IX M P AO1 R T AX N T
impossible IX M P AA1 S AX B AX L / inside IH N S AY1 D / instead IX N S T EH1 D / iron AY1 ER N
island AY1 L AX N D / isn't IH1 Z AX N T / itself IH T S EH1 L F
job JH AA1 B / join JH OY1 N / journey JH ER1 N IY / juice JH UW1 S / jump JH AH1 M P / just JH AH1 S T
keep K IY1 P / kid K IH1 D / kill K IH1 L / kind K AY1 N D / king K IH1 NG / kitchen K IH1 CH AX N
knew N UW1 / knife N AY1 F / knock N AA1 K / know N OW1 / known N OW1 N
lady L EY1 D IY / lamp L AE1 M P / language L AE1 NG G W AX JH / large L AA1 R JH / last L AE1 S T
later L EY1 T ER / laugh L AE1 F / leaf L IY1 F / learn L ER1 N / least L IY1 S T / leave L IY1 V
left L EH1 F T / leg L EH1 G / less L EH1 S / let L EH1 T / let's L EH1 T S / letter L EH1 T ER / lie L AY1
life L AY1 F / light L AY1 T / lighthouse L AY1 T HH AW2 S / like L AY1 K / lion L AY1 AX N / listen L IH1 S AX N
little L IH1 T AX L / live L IH1 V / lonely L OW1 N L IY / long L AO1 NG / look L UH1 K / lose L UW1 Z
lost L AO1 S T / lot L AA1 T / loud L AW1 D / love L AH1 V / lovely L AH1 V L IY / low L OW1 / lucky L AH1 K IY
machine M AX SH IY1 N / magic M AE1 JH IX K / make M EY1 K / mama M AA1 M AX / man M AE1 N / many M EH1 N IY
married M AE1 R IY D / master M AE1 S T ER / matter M AE1 T ER / maybe M EY1 B IY / mean M IY1 N / meant M EH1 N T
measure M EH1 ZH ER / meet M IY1 T / men M EH1 N / message M EH1 S AX JH / middle M IH1 D AX L
midnight M IH1 D N AY2 T / million M IH1 L Y AX N / mind M AY1 N D / mine M AY1 N / minute M IH1 N AX T
mirror M IH1 R ER / miss M IH1 S / mister M IH1 S T ER / mom M AA1 M / moment M OW1 M AX N T / money M AH1 N IY
monkey M AH1 NG K IY / monster M AA1 N S T ER / month M AH1 N TH / moon M UW1 N / more M AO1 R
morning M AO1 R N IX NG / most M OW1 S T / mother M AH1 DH ER / mountain M AW1 N T AX N / mouse M AW1 S
mouth M AW1 TH / move M UW1 V / movie M UW1 V IY / much M AH1 CH / mum M AH1 M / mummy M AH1 M IY
music M Y UW1 Z IX K / myself M AY S EH1 L F / mystery M IH1 S T ER IY
name N EY1 M / natural N AE1 CH ER AX L / near N IH1 R / nearly N IH1 R L IY / need N IY1 D
neighbor N EY1 B ER / neighbour N EY1 B ER / neither N IY1 DH ER / never N EH1 V ER / new N UW1 / next N EH1 K S T
nice N AY1 S / night N AY1 T / nine N AY1 N / nineteen N AY N T IY1 N / ninety N AY1 N T IY / ninth N AY1 N TH
no N OW1 / nobody N OW1 B AX D IY / noise N OY1 Z / none N AH1 N / north N AO1 R TH / nose N OW1 Z
nothing N AH1 TH IX NG / now N AW1 / nowhere N OW1 W EH2 R / number N AH1 M B ER
ocean OW1 SH AX N / off AO1 F / often AO1 F AX N / oil OY1 L / okay OW K EY1 / ok OW K EY1 / old OW1 L D / once W AH1 N S
one W AH1 N / only OW1 N L IY / open OW1 P AX N / orange AO1 R AX N JH / order AO1 R D ER / other AH1 DH ER
ought AO1 T / ourselves AW ER S EH1 L V Z / out AW1 T / outside AW T S AY1 D / over OW1 V ER / own OW1 N
paper P EY1 P ER / pardon P AA1 R D AX N / parent P EH1 R AX N T / party P AA1 R T IY / past P AE1 S T
people P IY1 P AX L / perfect P ER1 F IX K T / perhaps P ER HH AE1 P S / person P ER1 S AX N / picture P IH1 K CH ER
piece P IY1 S / pirate P AY1 R AX T / place P L EY1 S / plan P L AE1 N / planet P L AE1 N AX T / play P L EY1
please P L IY1 Z / pleasure P L EH1 ZH ER / pocket P AA1 K AX T / police P AX L IY1 S / poor P UH1 R
possible P AA1 S AX B AX L / power P AW1 ER / pretty P R IH1 T IY / prince P R IH1 N S / princess P R IH1 N S EH2 S
probably P R AA1 B AX B L IY / problem P R AA1 B L AX M / promise P R AA1 M AX S / proud P R AW1 D / pull P UH1 L
push P UH1 SH / put P UH1 T
queen K W IY1 N / question K W EH1 S CH AX N / quick K W IH1 K / quiet K W AY1 AX T / quite K W AY1 T
rabbit R AE1 B AX T / rain R EY1 N / reach R IY1 CH / read R IY1 D / ready R EH1 D IY / real R IY1 L
really R IH1 L IY / reason R IY1 Z AX N / remember R IX M EH1 M B ER / rescue R EH1 S K Y UW / rest R EH1 S T
return R IX T ER1 N / river R IH1 V ER / road R OW1 D / robot R OW1 B AA2 T / rocket R AA1 K AX T / roof R UW1 F
room R UW1 M / rope R OW1 P / rough R AH1 F / run R AH1 N
sad S AE1 D / safe S EY1 F / said S EH1 D / sail S EY1 L / sailor S EY1 L ER / same S EY1 M / save S EY1 V
saw S AO1 / say S EY1 / says S EH1 Z / scared S K EH1 R D / school S K UW1 L / science S AY1 AX N S / sea S IY1
search S ER1 CH / second S EH1 K AX N D / secret S IY1 K R AX T / see S IY1 / seen S IY1 N / sent S EH1 N T
serious S IH1 R IY AX S / seven S EH1 V AX N / seventeen S EH V AX N T IY1 N / seventy S EH1 V AX N T IY
several S EH1 V R AX L / shadow SH AE1 D OW / shoe SH UW1 / shoot SH UW1 T / shoulder SH OW1 L D ER
shouldn't SH UH1 D AX N T / show SH OW1 / shut SH AH1 T / sick S IH1 K / side S AY1 D / silence S AY1 L AX N S
silver S IH1 L V ER / simple S IH1 M P AX L / since S IH1 N S / sir S ER1 / sister S IH1 S T ER / sky S K AY1
sleep S L IY1 P / slow S L OW1 / slowly S L OW1 L IY / small S M AO1 L / smile S M AY1 L / smoke S M OW1 K
snow S N OW1 / soft S AO1 F T / soldier S OW1 L JH ER / somebody S AH1 M B AX D IY / someone S AH1 M W AH2 N
something S AH1 M TH IX NG / sometimes S AH1 M T AY2 M Z / somewhere S AH1 M W EH2 R / son S AH1 N / song S AO1 NG
soon S UW1 N / sorry S AA1 R IY / sort S AO1 R T / soul S OW1 L / sound S AW1 N D / south S AW1 TH / space S P EY1 S
special S P EH1 SH AX L / spirit S P IH1 R AX T / stairs S T EH1 R Z / star S T AA1 R / start S T AA1 R T
stay S T EY1 / steady S T EH1 D IY / steal S T IY1 L / still S T IH1 L / stomach S T AH1 M AX K / stop S T AA1 P
storm S T AO1 R M / story S T AO1 R IY / strange S T R EY1 N JH / strong S T R AO1 NG / stupid S T UW1 P AX D
such S AH1 CH / suddenly S AH1 D AX N L IY / sugar SH UH1 G ER / sun S AH1 N / super S UW1 P ER
suppose S AX P OW1 Z / sure SH UH1 R / surprise S ER P R AY1 Z / sword S AO1 R D
table T EY1 B AX L / take T EY1 K / talk T AO1 K / teacher T IY1 CH ER / tear T IH1 R / tell T EH1 L / ten T EH1 N
terrible T EH1 R AX B AX L / thank TH AE1 NG K / thanks TH AE1 NG K S / themselves DH EH M S EH1 L V Z / then DH EH1 N
these DH IY1 Z / thing TH IH1 NG / think TH IH1 NG K / third TH ER1 D / thirteen TH ER T IY1 N / thirty TH ER1 T IY
this DH IH1 S / those DH OW1 Z / though DH OW1 / thought TH AO1 T / thousand TH AW1 Z AX N D / three TH R IY1
through TH R UW1 / threw TH R UW1 / tiger T AY1 G ER / time T AY1 M / tiny T AY1 N IY / tired T AY1 ER D
today T AX D EY1 / together T AX G EH1 DH ER / tomorrow T AX M AA1 R OW / tonight T AX N AY1 T / too T UW1
took T UH1 K / touch T AH1 CH / toward T AO1 R D / towards T AO1 R D Z / tower T AW1 ER / town T AW1 N
treasure T R EH1 ZH ER / tree T R IY1 / trouble T R AH1 B AX L / true T R UW1 / trust T R AH1 S T / truth T R UW1 TH
try T R AY1 / turn T ER1 N / twelve T W EH1 L V / twenty T W EH1 N T IY / twice T W AY1 S / two T UW1
ugly AH1 G L IY / uncle AH1 NG K AX L / under AH1 N D ER / understand AH N D ER S T AE1 N D
unless AX N L EH1 S / until AX N T IH1 L / up AH1 P / upon AX P AA1 N / use Y UW1 Z / usual Y UW1 ZH UW AX L
usually Y UW1 ZH UW AX L IY
very V EH1 R IY / village V IH1 L AX JH / voice V OY1 S
wait W EY1 T / walk W AO1 K / wall W AO1 L / want W AA1 N T / war W AO1 R / warm W AO1 R M / wasn't W AH1 Z AX N T
watch W AA1 CH / water W AO1 T ER / wave W EY1 V / way W EY1 / wear W EH1 R / weather W EH1 DH ER
welcome W EH1 L K AX M / well W EH1 L / went W EH1 N T / weren't W ER1 N T / what W AH1 T / what's W AH1 T S
wheel W IY1 L / when W EH1 N / where W EH1 R / where's W EH1 R Z / which W IH1 CH / while W AY1 L
whisper W IH1 S P ER / white W AY1 T / who HH UW1 / who's HH UW1 Z / whole HH OW1 L / whose HH UW1 Z / why W AY1
wild W AY1 L D / win W IH1 N / wind W IH1 N D / window W IH1 N D OW / wise W AY1 Z / witch W IH1 CH
without W IH DH AW1 T / wizard W IH1 Z ER D / wolf W UH1 L F / woman W UH1 M AX N / women W IH1 M AX N
won't W OW1 N T / wonder W AH1 N D ER / wonderful W AH1 N D ER F AX L / wood W UH1 D / word W ER1 D
work W ER1 K / world W ER1 L D / worry W ER1 IY / worse W ER1 S / worst W ER1 S T / worth W ER1 TH
wouldn't W UH1 D AX N T / wow W AW1 / wrong R AO1 NG
yeah Y AE1 AX / year Y IH1 R / yellow Y EH1 L OW / yes Y EH1 S / yesterday Y EH1 S T ER D EY2 / yet Y EH1 T
young Y AH1 NG / yours Y AO1 R Z / yourself Y ER S EH1 L F / youth Y UW1 TH
zero Z IH1 R OW
hers HH ER1 Z / ours AW1 ER Z / theirs DH EH1 R Z / no-one N OW1 W AH2 N
six S IH1 K S / sixteen S IH K S T IY1 N / sixty S IH1 K S T IY / forty F AO1 R T IY / fifteen F IH F T IY1 N
fifty F IH1 F T IY / fifth F IH1 F TH / eighth EY1 TH / twelfth T W EH1 L F TH / billion B IH1 L Y AX N
point P OY1 N T / percent P ER S EH1 N T / dollar D AA1 L ER / euro Y UH1 R OW / minus M AY1 N AX S / plus P L AH1 S
missus M IH1 S AX Z / saint S EY1 N T / street S T R IY1 T / versus V ER1 S AX S / et EH1 T / cetera S EH1 T ER AX
robin R AA1 B AX N / max M AE1 K S / anna AE1 N AX / mira M IH1 R AX / tom T AA1 M / otto AA1 T OW / walter W AO1 L T ER
kara K AA1 R AX / mila M IY1 L AX / jun JH UH1 N / amara AX M AA1 R AX / ben B EH1 N / emma EH1 M AX / lily L IH1 L IY
sam S AE1 M / jack JH AE1 K / peter P IY1 T ER / paul P AO1 L / john JH AA1 N / mary M EH1 R IY / sarah S EH1 R AX
david D EY1 V AX D / maria M AX R IY1 AX / leo L IY1 OW / nina N IY1 N AX / luna L UW1 N AX
oh OW1 / ah AA1 / aha AA HH AA1 / uh AH1 / um AH1 M / hm HH M / hmm HH M / mm M / mmm M / huh HH AH1
hey HH EY1 / hi HH AY1 / ha HH AA1 / haha HH AA1 HH AA1 / hahaha HH AA1 HH AA1 HH AA1 / hehe HH EH1 HH EH1
ho HH OW1 / hooray HH UH R EY1 / hurray HH UH R EY1 / yay Y EY1 / yippee Y IH P IY1 / ouch AW1 CH / ow AW1 / oops UW1 P S
whoops W UW1 P S / ugh AH1 G / ew IY1 UW / eek IY1 K / phew F Y UW1 / shh SH / sh SH / ssh SH / psst P S T / pst P S T
brr B R ER1 / grr G ER1 / whoa W OW1 / yikes Y AY1 K S / nope N OW1 P / yep Y EH1 P / yup Y AH1 P / nah N AA1
gonna G AH1 N AX / wanna W AA1 N AX / gotta G AA1 T AX / kinda K AY1 N D AX / lemme L EH1 M IY / gimme G IH1 M IY
tada T AX D AA1 / boo B UW1 / wee W IY1 / aye AY1 / alas AX L AE1 S / ahoy AX HH OY1 / amen EY M EH1 N
bravo B R AA1 V OW / hush HH AH1 SH / mate M EY1 T / sweetheart S W IY1 T HH AA2 R T
listenin L IH1 S AX N IX N
one's W AH1 N Z / o'clock AX K L AA1 K / ma'am M AE1 M / y'all Y AO1 L / ain't EY1 N T / 'cause K AH1 Z / 'em AX M
idiot IH1 D IY AX T / area EH1 R IY AX / hospital HH AA1 S P IH T AX L / history HH IH1 S T R IY
interesting IH1 N T R AX S T IX NG / temperature T EH1 M P R AX CH ER / vegetable V EH1 JH T AX B AX L
minister M IH1 N AX S T ER / president P R EH1 Z AX D AX N T / government G AH1 V ER M AX N T
animated AE1 N AX M EY2 T AX D / animation AE2 N AX M EY1 SH AX N / camera K AE1 M R AX / film F IH1 L M
television T EH1 L AX V IH2 ZH AX N / telephone T EH1 L AX F OW2 N / photograph F OW1 T AX G R AE2 F
signal S IH1 G N AX L / color's K AH1 L ER Z / energy EH1 N ER JH IY / engineer EH N JH AX N IH1 R / control K AX N T R OW1 L
adventure AE D V EH1 N CH ER / attack AX T AE1 K / apologize AX P AA1 L AX JH AY2 Z / appear AX P IH1 R
beast B IY1 S T / blow B L OW1 / born B AO1 R N / burn B ER1 N / chicken CH IH1 K AX N / choice CH OY1 S / clear K L IH1 R
close K L OW1 Z / corner K AO1 R N ER / count K AW1 N T / courage K ER1 AX JH / cousins K AH1 Z AX N Z / delicious D IX L IH1 SH AX S
destroy D IX S T R OY1 / disappear D IH S AX P IH1 R / emergency IX M ER1 JH AX N S IY / escape IX S K EY1 P
everest EH1 V R AX S T / evenings IY1 V N IX NG Z / fault F AO1 L T / fellow F EH1 L OW / fortune F AO1 R CH AX N
frightened F R AY1 T AX N D / harbors HH AA1 R B ER Z / hidden HH IH1 D AX N / horrible HH AO1 R AX B AX L
kingdom K IH1 NG D AX M / knight N AY1 T / lantern L AE1 N T ER N / lightning L AY1 T N IX NG / marry M AE1 R IY
meow M IY AW1 / nephew N EH1 F Y UW / niece N IY1 S / opposite AA1 P AX Z AX T / palace P AE1 L AX S
patience P EY1 SH AX N S / precious P R EH1 SH AX S / prepare P R IX P EH1 R / protect P R AX T EH1 K T
radio R EY1 D IY OW / recipe R EH1 S AX P IY / ridiculous R IX D IH1 K Y AX L AX S / robots R OW1 B AA2 T S
sandwich S AE1 N D W IH2 CH / scissors S IH1 Z ER Z / squirrel S K W ER1 AX L / stranger S T R EY1 N JH ER
thunder TH AH1 N D ER / tongue T AH1 NG / tough T AH1 F / universe Y UW1 N AX V ER2 S / vanish V AE1 N IX SH
volcano V AA L K EY1 N OW / warning W AO1 R N IX NG / whale W EY1 L / wing W IH1 NG / winter W IH1 N T ER
summer S AH1 M ER / spring S P R IH1 NG / autumn AO1 T AX M / butter B AH1 T ER / cake K EY1 K / soup S UW1 P
egg EH1 G / door's D AO1 R Z / anywhere EH1 N IY W EH2 R / evermore EH2 V ER M AO1 R / horizon HH ER AY1 Z AX N
lens L EH1 N Z / beam B IY1 M / keeper K IY1 P ER / ghosts G OW1 S T S / wander W AA1 N D ER / whistle W IH1 S AX L
monday M AH1 N D EY / tuesday T UW1 Z D EY / wednesday W EH1 N Z D EY / thursday TH ER1 Z D EY / friday F R AY1 D EY
saturday S AE1 T ER D EY / sunday S AH1 N D EY / january JH AE1 N Y UW EH2 R IY / february F EH1 B Y AX W EH2 R IY
march M AA1 R CH / april EY1 P R AX L / june JH UW1 N / july JH AX L AY1 / august AO1 G AX S T
september S EH P T EH1 M B ER / october AA K T OW1 B ER / november N OW V EH1 M B ER / december D IX S EH1 M B ER
christmas K R IH1 S M AX S / world's W ER1 L D Z / moonlight M UW1 N L AY2 T / starlight S T AA1 R L AY2 T
`;

/** What a word is said with: in full, and lightly inside a sentence. */
export interface WordSound {
  full: readonly string[];
  light?: readonly string[];
}

let words: Map<string, WordSound> | null = null;

/** The sound of a word of the list (lower case); null when it is not in it. */
export function listedWord(word: string): WordSound | null {
  if (!words) {
    words = new Map();
    const entries = (text: string) => text.split(/[/\n]/).map((e) => e.trim());
    const add = (entry: string, light: boolean) => {
      if (!entry) return;
      const space = entry.indexOf(' ');
      const [first, second] = entry.slice(space + 1).split('|');
      const phones = (s: string) => s.trim().split(/\s+/);
      words!.set(
        entry.slice(0, space),
        light ? { light: phones(first), full: phones(second) } : { full: phones(first) },
      );
    };
    for (const e of entries(FULL)) add(e, false);
    for (const e of entries(LIGHT)) add(e, true);
  }
  return words.get(word) ?? null;
}

/** Every word of the list (tests check their phones). */
export function listedWords(): string[] {
  listedWord('');
  return [...words!.keys()];
}
