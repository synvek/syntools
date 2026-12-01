/**
 * M2-8：内置拼写词典（英文，约 700 词）。
 *
 * 这是**精简词典**，不是完整词表：它只负责"把明显的拼写错误挑出来"，不认识某个词不等于写错了。
 * 因此标记策略是「不认识的词 + 能在词典里找到编辑距离 1 的近似词」才标（见 `spellcheck.ts`），
 * 专有名词、产品名、代码标识符不会被误报。
 *
 * 词表刻意只收原形：复数 / 过去式 / 进行时 / 副词由 `baseForms()` 还原后再查，避免词表爆炸。
 */
const RAW = `
the a an and or but if then than that this these those there their theirs them they we our ours you your yours
i me my mine he she it its his her him us
is are was were be been being am do does did done doing have has had having will would shall should can could
may might must
not no nor so as at by for from in into of off on onto out over to up with within without about above across
after against along among around before behind below beneath beside between beyond during except inside near
outside since through throughout till toward under until upon via
all any both each either few many more most much neither none other some such own same very too also just only
even ever never always often sometimes usually already again still yet once twice here where when why how what
which who whom whose
one two three four five six seven eight nine ten first second third next last
yes please thanks thank

add allow answer apply appear ask become begin believe bring build buy call carry change choose clear close come
compare complete consider continue cook copy count create cut decide describe design develop die differ discuss
divide draw drive drop eat edit end enjoy enter expect explain fall feel fill find finish fit follow forget get
give go grow happen hear help hold hope include increase insert keep know learn leave let lie like listen live
look lose love make mean meet mention mind miss move need notice offer open order organize pay pick place plan
play point prepare present press print produce provide publish pull push put read receive record reduce remember
remove repeat replace reply report require rest return run save say search see seem select sell send serve set
share show shut sing sit sleep sort speak spend stand start stay stop study suggest support take talk teach tell
think throw turn understand update use view visit wait walk want watch wear win wish work worry write

address age air apple area arm art article author background bank base basis bed bedroom beginning body book
bottom box boy bread breakfast bridge brother budget building bus business camera card care career car case
cause cell center century chair chance chapter child children city class clock coach coat code coffee cold
college color column combination comfort comment company computer condition conference connection content
context control cost country course cover culture cup customer data date daughter day deal death decision
degree department detail development difference dinner direction director discussion disease doctor dog door
draft driver earth economy edge education effect effort egg election element email employee energy engine
environment error event example exchange excuse exercise experience expert eye face fact factor factory family
father feature field figure file film finger fire fish flight floor flower food foot force form friend front
fruit function future game garden gas girl glass goal gold government grade grass group growth guess guest
guide hair half hall hand hat head health heart heat height history hole holiday home homework horse hospital
hotel hour house idea image impact income industry information input interest internet interview island issue
item job journey judge key kid kind kitchen knowledge lab lady lake land language law leader leaf learning
lesson letter level life light line link list literature location lot lunch machine magazine mail main majority
manager map market material math matter meal meaning meat media medicine meeting member memory message method
middle milk minute mistake model moment money month mother motion mountain mouth movement movie music name
nation nature neck network news newspaper night noise north nose note nothing number object ocean office oil
opinion option orange organization original output page pain paint pair paper parent park part party pass past
path patient pattern peace people percent period person phone photo phrase picture piece plant player point
police policy pool population position practice president pressure price problem process product program
project property purpose quality question quote radio rain range rate reason recipe region relationship
research resource response result revenue review rice river road rock role room rule safety salad sale salt
sample scene school science score screen sea season seat section sector security sense series service session
slide presentation animation transition layout chart graphic font paragraph bullet master deck theme
shape sheet shelf ship shirt shoe shop shoulder side sign signal silver sister site situation size skill skin
sky smile snow society software soil solution son song sound soup source south space speaker speech speed
sport spring staff stage star state statement station steam steel step stock stomach stone storage store storm
story strategy street stress string structure student studio stuff style subject success sugar summer sun
supply surface survey table talk target task tea teacher team technology telephone television temperature term
test text theory thing thought thread time title today tomorrow tonight tool top topic total touch tour town
trade traffic train training transfer travel tree trip trouble truck truth type unit university user value
variety vehicle version video village virus vision voice volume wage wall war water way wealth weather week
weight west wheel white whole wife wind window wine winter woman word work worker world writer yard year
yesterday

able available average bad beautiful best better big black blue bright brown busy careful central certain
cheap clean clever close cold common complete correct dark dear deep different difficult digital direct dry
early easy economic educational effective efficient either empty enough entire equal excellent fair familiar
famous fast favorite final fine firm flat foreign formal free fresh friendly full funny general glad good grand
gray great happy hard heavy high hot huge human ill important impossible interesting international large late
legal less likely little live local long loose loud low lucky main major male medical medium mild modern moral
national natural necessary negative new nice normal old open opposite original poor popular positive possible
practical pretty private probably public quick quiet rare real recent red regular related rich right rough
round sad safe scared scientific serious short sick similar simple single slight slow small smart smooth social
soft solid special specific standard steady straight strange strong stupid successful sudden sure sweet tall
technical temporary terrible thick thin tight tiny tired total tough true typical ugly unable unique universal
unusual upper useful usual various warm weak wealthy weird well wet wide wild willing wonderful wooden wrong
yellow young

ok api css html http https json pdf ppt pptx url xml app web ui ux ai
monday tuesday wednesday thursday friday saturday sunday
january february march april may june july august september october november december
microsoft powerpoint excel word windows office google apple
`;

/** 词典（小写） */
export const SPELL_WORDS: ReadonlySet<string> = new Set(
  RAW.split(/\s+/).filter((word) => word.length > 0),
);
