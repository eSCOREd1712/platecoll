#!/usr/bin/env node
/**
 * fill-country-names-ru.mjs — заполнение nameRu стран и RU-заголовков секционных периодов.
 *
 * Данные-only (код не меняется, гейты не затрагиваются).
 *  - country.nameRu   <- статическая карта nameEn -> nameRu (только где NULL/пусто).
 *  - period.titleRu   <- карта секционных заголовков (Civilian -> Гражданские, ...).
 *                        Годовые диапазоны («1926–1946», «1990–н.в.») НЕ трогаются.
 *
 * Usage:
 *   node scripts/fill-country-names-ru.mjs          # dry-run (только показать план)
 *   node scripts/fill-country-names-ru.mjs --apply  # применить изменения к БД
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APPLY = process.argv.includes('--apply');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB = path.join(ROOT, 'apps/backend/data/database.sqlite');

/* ------------------------------------------------------------------ *
 * Карта nameEn -> nameRu для стран (580 записей, по фактическим
 * значениям nameEn в БД). Caps-источник -> CAPS-перевод, смешанный
 * регистр -> обычный. Сомнительные/исторические — с пояснением в скобках.
 * ------------------------------------------------------------------ */
const COUNTRY_RU = {
  'BAHAMAS - Islands and Districts': 'БАГАМЫ — острова и районы',
  'Abenaki Nation of Missisquoi': 'Нация абенаков Миссискуа',
  'GEORGIA': 'ГРУЗИЯ',
  'Absentee Shawnee Tribe': 'Племя абсенти-шони',
  'Abu Dhabi': 'Абу-Даби',
  'SOUTH YEMEN': 'ЮЖНЫЙ ЙЕМЕН',
  'AFGHANISTAN': 'АФГАНИСТАН',
  'A F R I C A': 'АФРИКА',
  'GABON': 'ГАБОН',
  'Aguascalientes': 'Агуаскальентес',
  'Palau - States': 'Палау — штаты',
  'Ajman': 'Аджман',
  'Alabama': 'Алабама',
  'Åland': 'Аландские острова',
  'Alaska': 'Аляска',
  'ALBANIA': 'АЛБАНИЯ',
  'Alberta': 'Альберта',
  'Alderney': 'Олдерни',
  'Unrecognized Entities United States of America': 'Непризнанные образования США',
  'ALGERIA': 'АЛЖИР',
  'American Samoa': 'Американское Самоа',
  'American Zone in GERMANY': 'Германия — американская зона',
  'A M E R I C A S': 'АМЕРИКА',
  'ANDORRA': 'АНДОРРА',
  'ANGOLA': 'АНГОЛА',
  'Anguilla': 'Ангилья',
  'Antarctica': 'Антарктика',
  'ANTIGUA AND BARBUDA': 'АНТИГУА И БАРБУДА',
  'Apache Tribe': 'Племя апачей',
  'ARGENTINA': 'АРГЕНТИНА',
  'Buenos Aires (City)': 'Буэнос-Айрес (город)',
  'Buenos Aires (Province)': 'Буэнос-Айрес (провинция)',
  'Catamarca': 'Катамарка',
  'Chaco': 'Чако',
  'Chubut': 'Чубут',
  'Córdoba': 'Кордова',
  'Corrientes': 'Корриентес',
  'Entre Rios': 'Энтре-Риос',
  'Formosa': 'Формоса',
  'Jujuy': 'Жужуй',
  'La Pampa': 'Ла-Пампа',
  'La Rioja': 'Ла-Риоха',
  'Mendoza': 'Мендоса',
  'Misiones': 'Мисьонес',
  'Neuquén': 'Неукен',
  'Rio Negro': 'Рио-Негро',
  'Salta': 'Сальта',
  'San Juan': 'Сан-Хуан',
  'San Luis': 'Сан-Луис',
  'Santa Cruz': 'Санта-Крус',
  'Santa Fe': 'Санта-Фе',
  'Santiago del Estero': 'Сантьяго-дель-Эстеро',
  'Tierra del Fuego': 'Огненная Земля',
  'Tucum&aacute;n': 'Тукуман',
  'Arizona': 'Аризона',
  'Arkansas': 'Арканзас',
  'ARMENIA': 'АРМЕНИЯ',
  'Artigas': 'Артигас',
  'Aruba': 'Аруба',
  'Saint Helena and Dependencies': 'Святая Елена и зависимые территории',
  'A S I A': 'АЗИЯ',
  'Maryland': 'Мэриленд',
  'GREECE': 'ГРЕЦИЯ',
  'O C E A N S': 'ОКЕАНИЯ',
  'AUSTRALIA': 'АВСТРАЛИЯ',
  'Australian Capital Territory': 'Австралийская столичная территория',
  'Christmas Island': 'Остров Рождества',
  'Cocos (Keeling) Islands': 'Кокосовые острова (Килинг)',
  'Queensland': 'Квинсленд',
  'Western Australia': 'Западная Австралия',
  'New South Wales': 'Новый Южный Уэльс',
  'Norfolk Island': 'Остров Норфолк',
  'Northern Territory': 'Северная территория',
  'South Australia': 'Южная Австралия',
  'Tasmania': 'Тасмания',
  'Victoria': 'Виктория',
  'AUSTRIA': 'АВСТРИЯ',
  'PAKISTAN': 'ПАКИСТАН',
  'AZERBAIJAN': 'АЗЕРБАЙДЖАН',
  'Azores': 'Азорские острова',
  'Native Americans in Wisconsin': 'Индейцы штата Висконсин',
  'Baja California': 'Нижняя Калифорния',
  'Baja California Sur': 'Южная Нижняя Калифорния',
  'BAHAMAS': 'БАГАМЫ',
  'BAHRAIN': 'БАХРЕЙН',
  'Spanish Island Groups': 'Испанские островные группы',
  'BANGLADESH': 'БАНГЛАДЕШ',
  'BARBADOS': 'БАРБАДОС',
  'Bay Mills Ojibwe Community': 'Община оджибве Бэй-Миллс',
  'BOTSWANA': 'БОТСВАНА',
  'BELARUS': 'БЕЛАРУСЬ',
  'Democratic Republic of the CONGO': 'ДЕМОКРАТИЧЕСКАЯ РЕСПУБЛИКА КОНГО',
  'BELGIUM': 'БЕЛЬГИЯ',
  'BELIZE': 'БЕЛИЗ',
  'BÉNIN': 'БЕНИН',
  'Bermuda': 'Бермуды',
  'BHUTAN': 'БУТАН',
  'NIGERIA': 'НИГЕРИЯ',
  'Bois Forte Band of Minnesota Chippewa': 'Чиппева Буа-Форте (Миннесота)',
  'BOLIVIA': 'БОЛИВИЯ',
  'Bonaire': 'Бонайре',
  'Souvenir, Booster, Commemorative License Plates': 'Сувенирные и памятные номерные знаки',
  'Bophuthatswana': 'Бопутатсвана',
  'BOSNIA-HERZEGOVINA': 'БОСНИЯ И ГЕРЦЕГОВИНА',
  'PAPUA NEW GUINEA': 'ПАПУА — НОВАЯ ГВИНЕЯ',
  'Unregistered or Uninhabited Territories': 'Незарегистрированные или необитаемые территории',
  'BRAZIL': 'БРАЗИЛИЯ',
  'British Columbia': 'Британская Колумбия',
  'British Honduras': 'Британский Гондурас',
  'INDIA': 'ИНДИЯ',
  'British Indian Ocean Territory': 'Британская территория в Индийском океане',
  'British Virgin Islands': 'Британские Виргинские острова',
  'GERMANY - British Zone': 'ГЕРМАНИЯ — британская зона',
  'BRUNEI': 'БРУНЕЙ',
  'BULGARIA': 'БОЛГАРИЯ',
  'BURKINA FASO': 'БУРКИНА-ФАСО',
  'MYANMAR': 'МЬЯНМА',
  'BURUNDI': 'БУРУНДИ',
  'Caddo Nation': 'Нация каддо',
  'California': 'Калифорния',
  'CAMBODIA': 'КАМБОДЖА',
  'CAMEROON': 'КАМЕРУН',
  'Campeche': 'Кампече',
  'CANADA': 'КАНАДА',
  'Manitoba': 'Манитоба',
  'New Brunswick': 'Нью-Брансуик',
  'Newfoundland and Labrador': 'Ньюфаундленд и Лабрадор',
  'Northwest Territories': 'Северо-Западные территории',
  'Nova Scotia': 'Новая Шотландия',
  'Nunavut': 'Нунавут',
  'Ontario': 'Онтарио',
  'Prince Edward Island': 'Остров Принца Эдуарда',
  'Québec': 'Квебек',
  'Saskatchewan': 'Саскачеван',
  'Yukon Territory': 'Территория Юкон',
  'Panamá Canal Zone': 'Зона Панамского канала',
  'Canelones': 'Канелонес',
  'Cape Province': 'Капская провинция',
  'CAPE VERDE': 'КАБО-ВЕРДЕ',
  'Cayman Islands': 'Каймановы острова',
  'CENTRAL AFRICAN REPUBLIC': 'ЦЕНТРАЛЬНОАФРИКАНСКАЯ РЕСПУБЛИКА',
  'Cerro Largo': 'Серро-Ларго',
  'Spanish North Africa': 'Испанская Северная Африка',
  'CHAD': 'ЧАД',
  'Native Americans in Washington': 'Индейцы штата Вашингтон',
  'Eastern Band of Cherokee Indians': 'Восточная группа чероки',
  'Cherokee Nation': 'Нация чероки',
  'Cheyenne-Arapaho Tribes': 'Племена шайеннов и арапахо',
  'Native Americans in South Dakota': 'Индейцы штата Южная Дакота',
  'Chiapas': 'Чьяпас',
  'Chickasaw Nation': 'Нация чикасо',
  'Chihuahua': 'Чиуауа',
  'CHILE': 'ЧИЛИ',
  'CHINA': 'КИТАЙ',
  'Hong Kong': 'Гонконг',
  'Macao': 'Макао',
  'Choctaw Nation': 'Нация чокто',
  'Chuuk': 'Чуук',
  'Ciskei': 'Цискей',
  'Citizen Potawatomi Nation': 'Нация граждан-потаватоми',
  'Coahuila': 'Коауила',
  'Colima': 'Колима',
  'COLOMBIA': 'КОЛУМБИЯ',
  'Colonia': 'Колония',
  'Colorado': 'Колорадо',
  'Comanche Nation': 'Нация команчей',
  'COMOROS': 'КОМОРЫ',
  'Republic of CONGO': 'РЕСПУБЛИКА КОНГО',
  'Connecticut': 'Коннектикут',
  'Cook Islands': 'Острова Кука',
  'COSTA RICA': 'КОСТА-РИКА',
  'CÔTE D\'IVOIRE': 'КОТ-Д’ИВУАР',
  'CROATIA': 'ХОРВАТИЯ',
  'CUBA': 'КУБА',
  'Curaҫao': 'Кюрасао',
  'CYPRUS': 'КИПР',
  'Northern Cyprus': 'Северный Кипр',
  'CZECH REPUBLIC': 'ЧЕХИЯ',
  'CZECHOSLOVAKIA': 'ЧЕХОСЛОВАКИЯ',
  'Danzig': 'Данциг (Вольный город)',
  'Delaware': 'Делавэр',
  'Delaware Nation': 'Нация делаваров',
  'DENMARK': 'ДАНИЯ',
  'Faroe Islands': 'Фарерские острова',
  'Greenland': 'Гренландия',
  'Spirit Lake Sioux Tribe': 'Племя сиу Спирит-Лейк',
  'Washington, District of Columbia': 'Вашингтон (округ Колумбия)',
  'Distrito Féderal': 'Федеральный округ',
  'DJIBOUTI': 'ДЖИБУТИ',
  'DOMINICA': 'ДОМИНИКА',
  'DOMINICAN REPUBLIC': 'ДОМИНИКАНСКАЯ РЕСПУБЛИКА',
  'Donetsk Peoples Republic': 'ДНР (Донецкая народная республика)',
  'Driving Orientation': 'Направление движения',
  'Dubai': 'Дубай',
  'Durango': 'Дуранго',
  'Durazno': 'Дурасно',
  'EAST GERMANY': 'ГДР (Восточная Германия)',
  'TIMOR LESTE': 'ТИМОР-ЛЕСТЕ',
  'Eastern Cape': 'Восточный Кейп',
  'Eastern Shawnee Tribe': 'Восточное племя шони',
  'ECUADOR': 'ЭКВАДОР',
  'Guayas': 'Гуаяс',
  'Pichincha': 'Пичинча',
  'Tungurahua': 'Тунгурахуа',
  'EGYPT': 'ЕГИПЕТ',
  'EL SALVADOR': 'САЛЬВАДОР',
  'EQUATORIAL GUINEA': 'ЭКВАТОРИАЛЬНАЯ ГВИНЕЯ',
  'ERITREA': 'ЭРИТРЕЯ',
  'ESTONIA': 'ЭСТОНИЯ',
  'ESWATINI': 'ЭСВАТИНИ',
  'ETHIOPIA': 'ЭФИОПИЯ',
  'E U R O P E': 'ЕВРОПА',
  'European Union': 'Европейский союз',
  'Event License Plates': 'Событийные номерные знаки',
  'Falkland Islands': 'Фолклендские острова',
  'FIJI': 'ФИДЖИ',
  'FINLAND': 'ФИНЛЯНДИЯ',
  'Flores': 'Флорес',
  'Florida': 'Флорида',
  'Fond du Lac Band of Lake Superior Chippewa': 'Чиппева Фон-дю-Лак (оз. Верхнее)',
  'FRANCE': 'ФРАНЦИЯ',
  'French Guiana': 'Французская Гвиана',
  'French Indochina': 'Французский Индокитай',
  'French Polynesia': 'Французская Полинезия',
  'French Southern and Antarctic Territory (Kerguelen Islands)': 'Французские южные и антарктические территории (Кергелен)',
  'Guadeloupe': 'Гваделупа',
  'Martinique': 'Мартиника',
  'Mayotte': 'Майотта',
  'New Caledonia': 'Новая Каледония',
  'Réunion': 'Реюньон',
  'Saint Barthélemy': 'Сен-Бартелеми',
  'Saint Martin': 'Сен-Мартен',
  'Saint Pierre and Miquelon': 'Сен-Пьер и Микелон',
  'Wallis and Futuna': 'Уоллис и Футуна',
  'Free State': 'Фри-Стейт',
  'GERMANY - French Zone': 'ГЕРМАНИЯ — французская зона',
  'Fujairah': 'Фуджейра',
  'SOMALIA': 'СОМАЛИ',
  'GAMBIA': 'ГАМБИЯ',
  'Gauteng': 'Гаутенг',
  'PALESTINE': 'ПАЛЕСТИНА',
  'Gazankulu': 'Газанкулу',
  'G E N E R A L': 'ОБЩИЙ РАЗДЕЛ',
  'GERMANY': 'ГЕРМАНИЯ',
  'GERMANY - Soviet Zone': 'ГЕРМАНИЯ — советская зона',
  'Military Forces in Germany': 'Военные силы в Германии',
  'Saarland': 'Саар (Саарланд)',
  'GHANA': 'ГАНА',
  'Gibraltar': 'Гибралтар',
  'KIRIBATI': 'КИРИБАТИ',
  'Grand Portage Band of Lake Superior Chippewa': 'Чиппева Гранд-Портаж (оз. Верхнее)',
  'GRENADA': 'ГРЕНАДА',
  'SAINT VINCENT and the GRENADINES': 'СЕНТ-ВИНСЕНТ И ГРЕНАДИНЫ',
  'Guam': 'Гуам',
  'Guanajuato': 'Гуанахуато',
  'GUATEMALA': 'ГВАТЕМАЛА',
  'Guernsey': 'Гернси',
  'Guerrero': 'Герреро',
  'GUINEA': 'ГВИНЕЯ',
  'GUINEA-BISSAU': 'ГВИНЕЯ-БИСАУ',
  'GUYANA': 'ГАЙАНА',
  'HAITI': 'ГАИТИ',
  'Hawai\'i': 'Гавайи',
  'Hidalgo': 'Идальго',
  'HONDURAS': 'ГОНДУРАС',
  'HUNGARY': 'ВЕНГРИЯ',
  'ICELAND': 'ИСЛАНДИЯ',
  'Idaho': 'Айдахо',
  'Illinois': 'Иллинойс',
  'Indiana': 'Индиана',
  'INDONESIA': 'ИНДОНЕЗИЯ',
  'Iowa': 'Айова',
  'Native Americans in Kansas': 'Индейцы штата Канзас',
  'Iowa Tribe': 'Племя айова',
  'IRAN': 'ИРАН',
  'IRAQ': 'ИРАК',
  'IRELAND': 'ИРЛАНДИЯ',
  'Isle of Man': 'Остров Мэн',
  'UNITED KINGDOM': 'ВЕЛИКОБРИТАНИЯ',
  'ISRAEL': 'ИЗРАИЛЬ',
  'ITALY': 'ИТАЛИЯ',
  'Jalisco': 'Халиско',
  'JAMAICA': 'ЯМАЙКА',
  'JAPAN': 'ЯПОНИЯ',
  'Okinawa and Ryukyu Islands': 'Окинава и острова Рюкю',
  'Jersey': 'Джерси',
  'JORDAN': 'ИОРДАНИЯ',
  'KaNgawane': 'Кангване',
  'Kansas': 'Канзас',
  'UKRAINE': 'УКРАИНА',
  'Kaw Nation': 'Нация кав (канза)',
  'KAZAKHSTAN': 'КАЗАХСТАН',
  'Keetoowah Band of Cherokee Indians': 'Банд китува чероки',
  'Kentucky': 'Кентукки',
  'KENYA': 'КЕНИЯ',
  'Keweenaw Bay Ojibwa Tribe': 'Племя оджибва Кивино-Бей',
  'Kickapoo Tribe': 'Племя кикапу',
  'Kiowa Tribe': 'Племя кайова',
  'NORTH KOREA': 'СЕВЕРНАЯ КОРЕЯ',
  'SOUTH KOREA': 'ЮЖНАЯ КОРЕЯ',
  'KOSOVO': 'КОСОВО',
  'Kosrae': 'Косраэ',
  'Trust Territory of the Pacific Islands': 'Подопечная территория Тихоокеанские острова',
  'KUWAIT': 'КУВЕЙТ',
  'MARSHALL ISLANDS': 'МАРШАЛЛОВЫ ОСТРОВА',
  'KwaNdebele': 'Квандебеле',
  'KwaZulu': 'Квазулу',
  'KwaZulu-Natal': 'Квазулу-Наталь',
  'KYRGYZSTAN': 'КЫРГЫЗСТАН',
  'Lac du Flambeau Ojibwe Nation': 'Нация оджибве Лак-дю-Фламбо',
  'LAOS': 'ЛАОС',
  'LATVIA': 'ЛАТВИЯ',
  'Lavalleja': 'Лавальеха',
  'LEBANON': 'ЛИВАН',
  'Lebowa': 'Лебова',
  'Leech Lake Band of Ojibwe': 'Оджибве Лич-Лейк',
  'Objective, Legend, Links': 'Цели, легенда, ссылки',
  'LESOTHO': 'ЛЕСОТО',
  'LIBERIA': 'ЛИБЕРИЯ',
  'LIBYA': 'ЛИВИЯ',
  'LIECHTENSTEIN': 'ЛИХТЕНШТЕЙН',
  'Limpopo': 'Лимпопо',
  'LITHUANIA': 'ЛИТВА',
  'Louisiana': 'Луизиана',
  'Luhansk Peoples Republic': 'ЛНР (Луганская народная республика)',
  'LUXEMBOURG': 'ЛЮКСЕМБУРГ',
  'MADAGASCAR': 'МАДАГАСКАР',
  'Madeira': 'Мадейра',
  'Maine': 'Мэн',
  'MALAWI': 'МАЛАВИ',
  'MALAYSIA': 'МАЛАЙЗИЯ',
  'MALDIVES': 'МАЛЬДИВЫ',
  'Maldonado': 'Мальдонадо',
  'MALI': 'МАЛИ',
  'MALTA': 'МАЛЬТА',
  'Sovereign Military Order of Malta': 'Суверенный Мальтийский орден',
  'Mandan, Hidatsa and Arikara Nations': 'Нации манданов, хидатса и арикара',
  'Native Americans in Massachusetts': 'Индейцы штата Массачусетс',
  'Massachusetts': 'Массачусетс',
  'MAURITANIA': 'МАВРИТАНИЯ',
  'MAURITIUS': 'МАВРИКИЙ',
  'Menominee Nation': 'Нация меномини',
  'MÉXICO': 'МЕКСИКА',
  'Michoacán': 'Мичоакан',
  'Morelos': 'Морелос',
  'Nayarit': 'Наярит',
  'Nuevo León': 'Нуэво-Леон',
  'Oaxaca': 'Оахака',
  'Puebla': 'Пуэбла',
  'Querétaro': 'Керетаро',
  'Quintana Roo': 'Кинтана-Роо',
  'San Luis Potosí': 'Сан-Луис-Потоси',
  'Sinaloa': 'Синалоа',
  'Sonora': 'Сонора',
  'Tabasco': 'Табаско',
  'Tamaulípas': 'Тамаулипас',
  'Tlaxcala': 'Тласкала',
  'Veracruz': 'Веракрус',
  'Yucatán': 'Юкатан',
  'Zacatecas': 'Сакатекас',
  'Miami Nation': 'Нация майами',
  'Miccosukee Indians': 'Индейцы микосуки',
  'Michigan': 'Мичиган',
  'MICRONESIA': 'МИКРОНЕЗИЯ',
  'Pohnpei (Ponape)': 'Понпеи (Понапе)',
  'Yap': 'Яп',
  'Midway Island': 'атолл Мидуэй',
  'Mille Lacs Band of Ojibwe': 'Оджибве Мил-Лакс',
  'Minnesota': 'Миннесота',
  'Miranda': 'Миранда',
  'Mississippi': 'Миссисипи',
  'Missouri': 'Миссури',
  'Modoc Tribe': 'Племя модоков',
  'MOLDOVA': 'МОЛДОВА',
  'MONACO': 'МОНАКО',
  'MONGOLIA': 'МОНГОЛИЯ',
  'Montana': 'Монтана',
  'MONTENEGRO': 'ЧЕРНОГОРИЯ',
  'Montevideo': 'Монтевидео',
  'Montserrat': 'Монтсеррат',
  'Moon': 'Луна',
  'MOROCCO': 'МАРОККО',
  'MOZAMBIQUE': 'МОЗАМБИК',
  'Mpumalanga': 'Мпумаланга',
  'Muscogee Nation': 'Нация мускоги',
  'NAMIBIA': 'НАМИБИЯ',
  'Nanticoke Indian Association': 'Ассоциация индейцев нантикок',
  'Natal': 'Наталь',
  'License Plates of Native Americans Alphabetically': 'Номерные знаки индейцев: по алфавиту',
  'License Plates of Native Americans By State': 'Номерные знаки индейцев: по штатам',
  'License Plates of Native Americans By Status': 'Номерные знаки индейцев: по статусу',
  'NAURU': 'НАУРУ',
  'Native Americans in New Mexico': 'Индейцы штата Нью-Мексико',
  'Nebraska': 'Небраска',
  'NEPAL': 'НЕПАЛ',
  'NETHERLANDS': 'НИДЕРЛАНДЫ',
  'Saba': 'Саба',
  'Sint Eustatius': 'Синт-Эстатиус',
  'Sint Maarten': 'Синт-Мартен',
  'Nevada': 'Невада',
  'SAINT KITTS and NEVIS': 'СЕНТ-КИТС И НЕВИС',
  'New Hampshire': 'Нью-Гэмпшир',
  'VANUATU': 'ВАНУАТУ',
  'New Jersey': 'Нью-Джерси',
  'New Mexico': 'Нью-Мексико',
  'New York': 'Нью-Йорк',
  'NEW ZEALAND': 'НОВАЯ ЗЕЛАНДИЯ',
  'Niue': 'Ниуэ',
  'NICARAGUA': 'НИКАРАГУА',
  'NIGER': 'НИГЕР',
  'North Carolina': 'Северная Каролина',
  'North Dakota': 'Северная Дакота',
  'NORTH MACEDONIA': 'СЕВЕРНАЯ МАКЕДОНИЯ',
  'NORTH YEMEN': 'СЕВЕРНЫЙ ЙЕМЕН',
  'Northern Cape': 'Северный Кейп',
  'Northern Mariana Islands': 'Северные Марианские острова',
  'Northwest': 'Северо-Западная провинция',
  'NORWAY': 'НОРВЕГИЯ',
  'Svalbard': 'Шпицберген',
  'Ohio': 'Огайо',
  'Oklahoma': 'Оклахома',
  'Olympic and Paralympic Games': 'Олимпийские и Паралимпийские игры',
  'OMAN': 'ОМАН',
  'Oneida Nation': 'Нация онайда',
  'Orange Free State': 'Оранжевое Свободное Государство',
  'Oregon': 'Орегон',
  'Osage Nation': 'Нация осейдж',
  'Otoe Missouria Tribe': 'Племя ото-миссурия',
  'Ottawa Tribe': 'Племя оттава',
  'PALAU': 'ПАЛАУ',
  'PANAMÁ': 'ПАНАМА',
  'PARAGUAY': 'ПАРАГВАЙ',
  'Native Americans in Maine': 'Индейцы штата Мэн',
  'Pawnee Nation': 'Нация пауни',
  'Paysandú': 'Пайсанду',
  'TANZANIA': 'ТАНЗАНИЯ',
  'Pennsylvania': 'Пенсильвания',
  'Peoria Nation': 'Нация пеория',
  'PERU': 'ПЕРУ',
  'PHILIPPINES': 'ФИЛИППИНЫ',
  'Pitcairn Islands': 'Острова Питкэрн',
  'POLAND': 'ПОЛЬША',
  'Ponca Nation': 'Нация понка',
  'PORTUGAL': 'ПОРТУГАЛИЯ',
  'Prototype License Plates': 'Прототипы номерных знаков',
  'Puerto Rico': 'Пуэрто-Рико',
  'QATAR': 'КАТАР',
  'Quapaw Tribe': 'Племя куапо',
  'QwaQwa': 'Кваква',
  'Ras al Khaimah': 'Рас-эль-Хайма',
  'Red Cliff Band of Lake Superior Chippewa': 'Чиппева Ред-Клифф (оз. Верхнее)',
  'Red Lake Band of Chippewa': 'Чиппева Ред-Лейк',
  'Rhode Island': 'Род-Айленд',
  'Rhodesia': 'Родезия',
  'Rivera': 'Ривера',
  'Rocha': 'Роча',
  'ROMANIA': 'РУМЫНИЯ',
  'Ruanda-Urundi': 'Руанда-Урунди',
  'SOLOMON ISLANDS': 'СОЛОМОНОВЫ ОСТРОВА',
  'RUSSIA': 'РОССИЯ',
  'RWANDA': 'РУАНДА',
  'Sac and Fox Nation': 'Нация саков и фоксов',
  'Saginaw Chippewa Tribe': 'Племя чиппева Сагино',
  'Western Sahara': 'Западная Сахара',
  'SAINT LUCIA': 'СЕНТ-ЛЮСИЯ',
  'Salto': 'Сальто',
  'SAMOA': 'САМОА',
  'Sample License Plates': 'Образцы номерных знаков',
  'San José': 'Сан-Хосе',
  'SAN MARINO': 'САН-МАРИНО',
  'SÂO TOMÉ AND PRINCIPE': 'САН-ТОМЕ И ПРИНСИПИ',
  'Sark': 'Сарк',
  'SAUDI ARABIA': 'САУДОВСКАЯ АРАВИЯ',
  'Scripts on License Plates': 'Надписи на номерных знаках',
  'Seminole Indians': 'Индейцы семинолы',
  'Seminole Nation': 'Нация семинолов',
  'Seneca Cayuga Tribe': 'Племя сенека-кайюга',
  'SENEGAL': 'СЕНЕГАЛ',
  'SERBIA': 'СЕРБИЯ',
  'SEYCHELLES': 'СЕЙШЕЛЫ',
  'Sharjah': 'Шарджа',
  'Shawnee Tribe': 'Племя шони',
  'SIERRA LEONE': 'СЬЕРРА-ЛЕОНЕ',
  'SINGAPORE': 'СИНГАПУР',
  'SLOVAKIA': 'СЛОВАКИЯ',
  'SLOVENIA': 'СЛОВЕНИЯ',
  'Soriano (ROU)': 'Сориано (Уругвай)',
  'SOUTH AFRICA': 'ЮАР (Южная Африка)',
  'Transkei': 'Транскей',
  'Transvaal': 'Трансвааль',
  'Venda': 'Венда',
  'Western Cape': 'Западный Кейп',
  'South Carolina': 'Южная Каролина',
  'South Dakota': 'Южная Дакота',
  'SOUTH SUDAN': 'ЮЖНЫЙ СУДАН',
  'Native Americans in Colorado': 'Индейцы штата Колорадо',
  'SOVIET UNION': 'СССР (Советский Союз)',
  'SPAIN': 'ИСПАНИЯ',
  'SRI LANKA': 'ШРИ-ЛАНКА',
  'SUDAN': 'СУДАН',
  'SURINAME': 'СУРИНАМ',
  'SWEDEN': 'ШВЕЦИЯ',
  'SWITZERLAND': 'ШВЕЙЦАРИЯ',
  'SYRIA': 'СИРИЯ',
  'Tacuarembó': 'Такуарембо',
  'TAIWAN': 'ТАЙВАНЬ',
  'TAJIKISTAN': 'ТАДЖИКИСТАН',
  'Tennessee': 'Теннесси',
  'Texas': 'Техас',
  'THAILAND': 'ТАИЛАНД',
  'TOGO': 'ТОГО',
  'TONGA': 'ТОНГА',
  'Tonkawa Tribe': 'Племя тонкава',
  'Treinta-y-Tres': 'Трейнта-и-Трес',
  'TRINIDAD and TOBAGO': 'ТРИНИДАД И ТОБАГО',
  'TUNISIA': 'ТУНИС',
  'TÜRKIYE': 'ТУРЦИЯ',
  'TURKMENISTAN': 'ТУРКМЕНИСТАН',
  'Turks and Caicos': 'Теркс и Кайкос',
  'Turtle Mountain Chippewa': 'Чиппева Тертл-Маунтин',
  'TUVALU': 'ТУВАЛУ',
  'UGANDA': 'УГАНДА',
  'Umm al Qaiwain': 'Умм-эль-Кайвайн',
  'UNITED ARAB EMIRATES': 'ОБЪЕДИНЁННЫЕ АРАБСКИЕ ЭМИРАТЫ',
  'United Nations': 'ООН (Организация Объединённых Наций)',
  'UNITED STATES OF AMERICA': 'СОЕДИНЁННЫЕ ШТАТЫ АМЕРИКИ',
  'Utah': 'Юта',
  'Vermont': 'Вермонт',
  'United States Virgin Islands': 'Виргинские острова (США)',
  'Virginia': 'Виргиния',
  'Wake Island': 'остров Уэйк',
  'Washington': 'Вашингтон',
  'West Virginia': 'Западная Виргиния',
  'Wisconsin': 'Висконсин',
  'Wyoming': 'Вайоминг',
  'Unrecognized Entities': 'Непризнанные образования',
  'URUGUAY': 'УРУГВАЙ',
  'UZBEKISTAN': 'УЗБЕКИСТАН',
  'VATICAN': 'ВАТИКАН',
  'VENEZUELA': 'ВЕНЕСУЭЛА',
  'Zulia': 'Сулия',
  'VIETNAM': 'ВЬЕТНАМ',
  'White Earth Band of Chippewa': 'Чиппева Уайт-Эрс',
  'Wichita Waco Keechi Tawakonie Tribes': 'Племена уичита, уако, кичай и тавакони',
  'Wyandotte Nation': 'Нация вайандот',
  'YEMEN': 'ЙЕМЕН',
  'Ysleta Del Sur Pueblo': 'Пуэбло Йслета-дель-Сур',
  'YUGOSLAVIA': 'ЮГОСЛАВИЯ',
  'ZAMBIA': 'ЗАМБИЯ',
  'ZIMBABWE': 'ЗИМБАБВЕ',
  'Abkhazia': 'Абхазия',
  'Benin': 'Бенин',
  'Bosnia and Herzegovina': 'Босния и Герцеговина',
  'Canal Zone': 'Зона Панамского канала',
  'Caribbean Netherlands': 'Карибские Нидерланды',
  'Channel Islands': 'Нормандские острова',
  'Republic of the Congo': 'Республика Конго',
  'Donetsk People\'s Republic': 'Донецкая Народная Республика',
  'Easter Island': 'Остров Пасхи',
  'Collectivity of Saint Martin': 'Община Сен-Мартен',
  'German Democratic Republic': 'Германская Демократическая Республика',
  'Bailiwick of Guernsey': 'Бейливик Гернси',
  'Ivory Coast': 'Кот-д’Ивуар (Берег Слоновой Кости)',
  'Luhansk People\'s Republic': 'Луганская Народная Республика',
  'Macau': 'Макао',
  'Mexico': 'Мексика',
  'Federated States of Micronesia': 'Федеративные Штаты Микронезии',
  'Northern Ireland': 'Северная Ирландия',
  'Panama': 'Панама',
  'Sahrawi Arab Democratic Republic': 'Сахарская Арабская Демократическая Республика',
  'São Tomé and Príncipe': 'Сан-Томе и Принсипи',
  'Somaliland': 'Сомалиленд',
  'South Ossetia': 'Южная Осетия',
  'Transnistria': 'Приднестровье',
  'Turkey': 'Турция',
  'Turks and Caicos Islands': 'Теркс и Кайкос',
  'British Overseas Territories': 'Британские заморские территории',
  'Vatican City': 'Ватикан',
  'Islamic State': 'Исламское государство',
  'territories of the United States': 'Территории США',
};

/* ------------------------------------------------------------------ *
 * Карта секционных заголовков периодов -> RU.
 * Применяется ТОЛЬКО к чисто секционным title (точное совпадение без
 * учёта регистра). Годовые диапазоны не совпадают ни с одним ключом
 * и потому не трогаются.
 * ------------------------------------------------------------------ */
const PERIOD_TITLE_RU = {
  'Civilian': 'Гражданские',
  'Police': 'Полиция',
  'Military': 'Военные',
  'Motorcycle': 'Мотоциклы',
  'Diplomatic': 'Дипломатические',
  'Trailer': 'Прицепы',
  'Government': 'Госслужбы',
  'Taxi': 'Такси',
  'Bus': 'Автобусы',
  'Fire': 'Пожарные',
  'Red Cross': 'Красный Крест',
  'UN': 'ООН',
  'Farm': 'Сельхоз',
  'Dealer': 'Автосалоны',
  'Historic': 'Исторические',
  'Official': 'Официальные',
  'Commercial': 'Коммерческие',
  'Consular': 'Консульские',
  'Ambulance': 'Скорая помощь',
  'Press': 'Пресса',
};
const PERIOD_RU_BY_KEY = new Map(Object.entries(PERIOD_TITLE_RU).map(([k, v]) => [k.toLowerCase(), v]));

/* Нормализация для резервного сопоставления (диакритика, апострофы,
 * HTML-сущности, битые символы вроде ҫ, регистр, пунктуация). */
const normalize = (s) =>
  s
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/ҫ/gi, 'c')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘]/g, "'")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');

const COUNTRY_BY_NORM = new Map();
for (const [en, ru] of Object.entries(COUNTRY_RU)) {
  const key = normalize(en);
  if (COUNTRY_BY_NORM.has(key) && COUNTRY_BY_NORM.get(key) !== ru) {
    console.warn(`WARN: нормализованная коллизия карты: "${en}" vs "${key}"`);
  } else {
    COUNTRY_BY_NORM.set(key, ru);
  }
}

/* ------------------------- sqlite3 CLI ------------------------- */
function sqliteJson(sql) {
  const out = execFileSync('sqlite3', ['-json', DB, sql], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return out.trim() ? JSON.parse(out) : [];
}

const esc = (v) => v.replace(/'/g, "''");

function applySql(statements) {
  const sql = `.bail on\nBEGIN IMMEDIATE;\n${statements.join(';\n')};\nCOMMIT;\n`;
  execFileSync('sqlite3', [DB], { input: sql, encoding: 'utf8' });
}

/* ----------------------------- main ----------------------------- */
const countries = sqliteJson(`SELECT id, nameEn, nameRu FROM country ORDER BY id;`);
const periods = sqliteJson(`SELECT id, titleEn, titleRu FROM period ORDER BY id;`);

// --- страны ---
const alreadyFilled = countries.filter((c) => c.nameRu != null && c.nameRu.trim() !== '');
const empty = countries.filter((c) => c.nameRu == null || c.nameRu.trim() === '');

const countryUpdates = [];
const unmatched = [];
const normSeen = new Set();
for (const c of empty) {
  const en = (c.nameEn ?? '').trim();
  let ru = Object.prototype.hasOwnProperty.call(COUNTRY_RU, c.nameEn) ? COUNTRY_RU[c.nameEn] : undefined;
  if (ru === undefined && en) {
    const nk = normalize(en);
    if (COUNTRY_BY_NORM.has(nk)) {
      ru = COUNTRY_BY_NORM.get(nk);
      normSeen.add(`${c.id}:${c.nameEn}`);
    }
  }
  if (ru === undefined) unmatched.push(c);
  else countryUpdates.push({ id: c.id, nameEn: c.nameEn, nameRu: ru });
}

// --- периоды: только чисто секционные заголовки ---
const periodUpdates = [];
const yearRanges = [];
for (const p of periods) {
  const title = (p.titleEn ?? '').trim();
  if (!title) {
    yearRanges.push(p);
    continue;
  }
  const ru = PERIOD_RU_BY_KEY.get(title.toLowerCase());
  if (ru === undefined) {
    yearRanges.push(p); // годовой диапазон или незнакомый формат — не трогаем
    continue;
  }
  if (p.titleRu != null && p.titleRu.trim() !== '') continue; // уже заполнен
  periodUpdates.push({ id: p.id, titleEn: p.titleEn, titleRu: ru });
}

// ----------------------------- отчёт -----------------------------
console.log(`БД: ${DB}`);
console.log(`Режим: ${APPLY ? 'APPLY (запись в БД)' : 'DRY-RUN (без записи)'}`);
console.log('');
console.log('=== Страны (country.nameRu) ===');
console.log(`Всего стран:            ${countries.length}`);
console.log(`Уже заполнено (до):     ${alreadyFilled.length}`);
console.log(`Пустых nameRu (до):     ${empty.length}`);
console.log(`Планируется заполнить:  ${countryUpdates.length}`);
console.log(`Нет в карте (останется): ${unmatched.length}`);
if (normSeen.size) console.log(`Заполнено через нормализацию (fallback): ${normSeen.size}`);
if (unmatched.length) {
  console.log('Без перевода:');
  for (const c of unmatched) console.log(`  id=${c.id} nameEn="${c.nameEn}"`);
}
console.log('');
console.log('=== Периоды (period.titleRu) ===');
console.log(`Всего периодов:         ${periods.length}`);
console.log(`Секционных к переводу:  ${periodUpdates.length}`);
console.log(`Годовых диапазонов (не трогаем): ${yearRanges.length}`);
const sectionCounts = {};
for (const u of periodUpdates) sectionCounts[u.titleEn] = (sectionCounts[u.titleEn] ?? 0) + 1;
for (const [t, n] of Object.entries(sectionCounts)) console.log(`  "${t}" -> "${sectionCounts[t] ? PERIOD_TITLE_RU[t] ?? PERIOD_RU_BY_KEY.get(t.toLowerCase()) : ''}" x${n}`);
console.log('');

if (!APPLY) {
  console.log('Dry-run: ничего не изменено. Для записи запусти с --apply.');
  process.exit(unmatched.length ? 2 : 0);
}

if (countryUpdates.length === 0 && periodUpdates.length === 0) {
  console.log('Нечего применять: все переводы уже на месте.');
  process.exit(0);
}

const stmts = [];
for (const u of countryUpdates) {
  stmts.push(`UPDATE country SET nameRu = '${esc(u.nameRu)}', updatedAt = datetime('now') WHERE id = ${u.id} AND (nameRu IS NULL OR TRIM(nameRu) = '')`);
}
for (const u of periodUpdates) {
  stmts.push(`UPDATE period SET titleRu = '${esc(u.titleRu)}', updatedAt = datetime('now') WHERE id = ${u.id} AND (titleRu IS NULL OR TRIM(titleRu) = '')`);
}
applySql(stmts);
console.log(`Применено: ${countryUpdates.length} стран + ${periodUpdates.length} периодов (${stmts.length} UPDATE).`);

// --- контроль после записи ---
const afterCountryEmpty = sqliteJson(`SELECT COUNT(*) AS n FROM country WHERE nameRu IS NULL OR TRIM(nameRu) = '';`)[0].n;
const afterPeriodEmpty = sqliteJson(`SELECT COUNT(*) AS n FROM period WHERE titleRu IS NULL OR TRIM(titleRu) = '';`)[0].n;
console.log('');
console.log('=== Проверка после записи ===');
console.log(`Стран с пустым nameRu:  ${afterCountryEmpty} из ${countries.length}`);
console.log(`Периодов с пустым titleRu: ${afterPeriodEmpty} из ${periods.length} (годовые диапазоны оставлены пустыми по заданию)`);
process.exit(afterCountryEmpty ? 2 : 0);
