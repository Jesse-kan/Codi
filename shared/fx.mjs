// Currency list and rate helpers (pure). Codes follow ISO 4217 as offered by open.er-api.com.

const RAW = `
VND|Đồng Việt Nam
CNY|Nhân dân tệ (Trung Quốc)
USD|Đô la Mỹ
JPY|Yên Nhật
KRW|Won Hàn Quốc
EUR|Euro
GBP|Bảng Anh
HKD|Đô la Hồng Kông
TWD|Đô la Đài Loan
THB|Baht Thái
SGD|Đô la Singapore
AUD|Đô la Úc
AED|UAE Dirham
AFN|Afghan Afghani
ALL|Albanian Lek
AMD|Armenian Dram
ANG|Netherlands Antillian Guilder
AOA|Angolan Kwanza
ARS|Argentine Peso
AWG|Aruban Florin
AZN|Azerbaijani Manat
BAM|Bosnia and Herzegovina Convertible Mark
BBD|Barbados Dollar
BDT|Bangladeshi Taka
BGN|Bulgarian Lev
BHD|Bahraini Dinar
BIF|Burundian Franc
BMD|Bermudian Dollar
BND|Brunei Dollar
BOB|Bolivian Boliviano
BRL|Brazilian Real
BSD|Bahamian Dollar
BTN|Bhutanese Ngultrum
BWP|Botswana Pula
BYN|Belarusian Ruble
BZD|Belize Dollar
CAD|Đô la Canada
CDF|Congolese Franc
CHF|Franc Thụy Sĩ
CLP|Chilean Peso
COP|Colombian Peso
CRC|Costa Rican Colon
CUP|Cuban Peso
CVE|Cape Verdean Escudo
CZK|Czech Koruna
DJF|Djiboutian Franc
DKK|Danish Krone
DOP|Dominican Peso
DZD|Algerian Dinar
EGP|Egyptian Pound
ERN|Eritrean Nakfa
ETB|Ethiopian Birr
FJD|Fiji Dollar
FKP|Falkland Islands Pound
GEL|Georgian Lari
GHS|Ghanaian Cedi
GIP|Gibraltar Pound
GMD|Gambian Dalasi
GNF|Guinean Franc
GTQ|Guatemalan Quetzal
GYD|Guyanese Dollar
HNL|Honduran Lempira
HTG|Haitian Gourde
HUF|Hungarian Forint
IDR|Rupiah Indonesia
ILS|Israeli New Shekel
INR|Rupee Ấn Độ
IQD|Iraqi Dinar
IRR|Iranian Rial
ISK|Icelandic Krona
JMD|Jamaican Dollar
JOD|Jordanian Dinar
KES|Kenyan Shilling
KGS|Kyrgyzstani Som
KHR|Riel Campuchia
KMF|Comorian Franc
KWD|Kuwaiti Dinar
KYD|Cayman Islands Dollar
KZT|Kazakhstani Tenge
LAK|Kíp Lào
LBP|Lebanese Pound
LKR|Sri Lanka Rupee
LRD|Liberian Dollar
LSL|Lesotho Loti
LYD|Libyan Dinar
MAD|Moroccan Dirham
MDL|Moldovan Leu
MGA|Malagasy Ariary
MKD|Macedonian Denar
MMK|Burmese Kyat
MNT|Mongolian Tugrik
MOP|Macanese Pataca
MRU|Mauritanian Ouguiya
MUR|Mauritian Rupee
MVR|Maldivian Rufiyaa
MWK|Malawian Kwacha
MXN|Mexican Peso
MYR|Ringgit Malaysia
MZN|Mozambican Metical
NAD|Namibian Dollar
NGN|Nigerian Naira
NIO|Nicaraguan Cordoba
NOK|Norwegian Krone
NPR|Nepalese Rupee
NZD|Đô la New Zealand
OMR|Omani Rial
PAB|Panamanian Balboa
PEN|Peruvian Sol
PGK|Papua New Guinean Kina
PHP|Peso Philippines
PKR|Pakistani Rupee
PLN|Polish Zloty
PYG|Paraguayan Guarani
QAR|Qatari Riyal
RON|Romanian Leu
RSD|Serbian Dinar
RUB|Russian Ruble
RWF|Rwandan Franc
SAR|Saudi Riyal
SBD|Solomon Islands Dollar
SCR|Seychellois Rupee
SDG|Sudanese Pound
SEK|Swedish Krona
SHP|Saint Helena Pound
SLE|Sierra Leonean Leone
SOS|Somali Shilling
SRD|Surinamese Dollar
SSP|South Sudanese Pound
STN|Sao Tome and Principe Dobra
SYP|Syrian Pound
SZL|Eswatini Lilangeni
TJS|Tajikistani Somoni
TMT|Turkmenistan Manat
TND|Tunisian Dinar
TOP|Tongan Paanga
TRY|Turkish Lira
TTD|Trinidad and Tobago Dollar
TZS|Tanzanian Shilling
UAH|Ukrainian Hryvnia
UGX|Ugandan Shilling
UYU|Uruguayan Peso
UZS|Uzbekistani Som
VES|Venezuelan Bolivar Soberano
VUV|Vanuatu Vatu
WST|Samoan Tala
XAF|Central African CFA Franc
XCD|East Caribbean Dollar
XCG|Caribbean Guilder
XDR|Special Drawing Rights
XOF|West African CFA Franc
XPF|CFP Franc
YER|Yemeni Rial
ZAR|South African Rand
ZMW|Zambian Kwacha
ZWL|Zimbabwean Dollar
`;

export const CURRENCIES = RAW.trim().split('\n').map((line) => {
  const [code, name] = line.split('|');
  return { code, name };
});

export const PINNED = ['VND', 'CNY', 'USD', 'JPY', 'KRW'];

function fold(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

export function sortedCurrencies(query) {
  const q = fold(query).trim();
  const list = q
    ? CURRENCIES.filter((c) => fold(c.code).includes(q) || fold(c.name).includes(q))
    : CURRENCIES.slice();
  const rank = (c) => {
    const i = PINNED.indexOf(c.code);
    return i === -1 ? PINNED.length : i;
  };
  return list
    .map((c, idx) => ({ c, idx }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.idx - b.idx)
    .map((x) => x.c);
}

// Returns null when no usable rate exists for a non-VND currency.
export function effectiveRate(code, autoRates, overrides) {
  if (code === 'VND') return { vndPerUnit: 1, source: 'auto' };
  const o = overrides && Number(overrides[code]);
  if (o > 0) return { vndPerUnit: o, source: 'override' };
  const a = autoRates && Number(autoRates[code]);
  if (a > 0) return { vndPerUnit: a, source: 'auto' };
  return null;
}

export function toVnd(amount, vndPerUnit) {
  return Math.round(amount * vndPerUnit);
}
