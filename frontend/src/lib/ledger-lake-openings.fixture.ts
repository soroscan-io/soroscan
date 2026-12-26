// Pubnet ledgers from the public archive that each opened an account. The one
// of 2015 is the whole file. The others keep the header and the transaction
// that opened the account, so the fixture stays small while the bytes stay
// genuine; `contested` is `feeBumped` with that transaction in it twice, the
// second time from another account.
function bytesOf(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}

/** One transaction of the first months, in the envelope used back then. */
export const old = {
  ledger: 556503,
  address: "GA5XIGA5C7QTPTWXQHY6MCJRMTRZDOSHR6EFIBNDQTCQHG262N4GGKTM",
  at: "2015-11-03T22:29:05.000Z",
  by: "GD6WU64OEP5C4LRBH6NK3MHYIA2ADN6K6II6EXPNVUR3ERBXT4AN4ACD",
  file: bytesOf(
    "KLUv/WS4CNUmAPRAAAh91wAAAQAAAABpX19FGGnwQ5awqLW5qMRPsHeGKri3sOsyA5RKDpYfvQAA" +
      "AAHSldLRt6lfJlKkj5dlT7qdCQL3+npbs9zM/KvaZg0yx7aiD/xWQrMRW7OFm3OfGQ4xZU9sXG9C" +
      "EkIdl6dnqHF+AAAAAFY5NTEAtd6hO7QJluL31eWQW5F2XeKxF4g6KMfm+AfQahy6KADT6rUqWnLI" +
      "esjq1g9B/SSHvX7KCA/eWNfl3kKxNJ42FQAIfdcOEHUbP4qWeAAAAARw5wtuAAAARgAAAwAAAGQF" +
      "9eEAAAAAMp+NO2Rw/J0pmuoZ1AJ9D9KQ0lXXwcGSDEJGi99f5ktpctT1y5o8Y5p5V3wZXTROHy7y" +
      "xtRHmk2vtpJVm0pCyiA1n+Es72O3JEWUENTU+BvgqAKa4aoq/46J/dfWQrt6k7glT5wVrtj7xDdW" +
      "P2s517GBW9ndrYDCsRFxd7Lj7P8eAAB4LOok2Qwz+Mu/K4wh/IUeWMGUsK0PKPXtEzJw+421EwAA" +
      "AGQACG5SAAAAAvGW1BRHuNJvIswP208YSamj+z4nAf1qe44j+i4uIT+arbD4QDQBt8ryEeJd7a0j" +
      "skQ3nwDeO3QYHRfhN87XgfHmCTFk45G6R4+IVAWjhMUDm17TeGMAAKWNBsuPcEBTWK3cU9v3v752" +
      "s+RDPE/A4uq3TcyKHhogf3Vi1n3IOhU9iaGzTwDBRF0pIVrfdoTn3nA/YE82nCYxxhNvOTwJAAAA" +
      "ASCXHxNc7hEedJjk2qQmx5kbFeSrZY6NleftN7iQngc4AABkAgh7awAdzWScAQEAOAIEAwMACH3R" +
      "A38Zl13TeAAIPUEAAAAeAAAACgERC07BokpLTOF+/vVKBwiAlop7hHGJTNeGGlY4MoPykyvi833d" +
      "8gw/jr9Bm2LtYO0miAaymXgVMaArp5C7iO2qRGawovvcLItX8e+PJAIRENdelYTvReHJvoxHmo87" +
      "fJBSORGwAdyuanN3sNOHqNSpACyYdkUM3L8VafUu69EvEoEi4R7juq15ymL00DNlAddunyFT4FyU" +
      "D4muC4t3bobdmjaSy+WDH4zk3V1RKqwIffSzNdrDeh3uqR4AkQGtX9WoH6V8A9X1qT5mS/hpM1nA" +
      "ZoUUB+6Lj7KEzd0aGhgn68NJrEvdMg6M+M+n4BDIdzsVSj/ZI9SvAp7mOOsvAD/W2xwOsYigdfhu" +
      "/ZlaqbBzDpXjqimuZsQ6T+ShKf13c/cC2YyQkkQIAAEltPzYWa7C+mNIQ4xImzw8EMmLbSG+T9PL" +
      "MMtolT75dwAAAAQAAAAPAAAACHRyYW5zZmVyAAAAEgAOAAAABm5hdGl2ZRECBmFtb3VudA8AAAAL" +
      "dG9fbXV4ZWRfaQ0AAAAgAgNmZQoAAAAAAFEgkIIJYKyKB+OmgSlBgvOFSJxEAbA2c6+VMEOj5NAJ" +
      "YOUlmooRNemWfSNmf107PN/iZGlpFnH72rAbHAH1fUNr/Ug/wepatXkM+GARhqIBIg+QB8gD5AF6" +
      "XOB4AsB7gPew/B7W5/2NwPa2gIsZDJtXt5dEz+HaAKtD2DHYPUFN/BMnwnLFSMGsW4rLaKgJvLC7" +
      "X3DVFiLB/s0CEtdN3EjAL01Z89qn2WJcUlAlZEwiIANvIoxzk5oUYY+E8cNiFAyEdmjQxQVMBGxm" +
      "77s=",
  ),
};

/** Opened with nothing in it by a sponsor, in a transaction another pays for. */
export const feeBumped = {
  ledger: 66194094,
  address: "GBUVXHTSYICPKBYPPXR22QHK6SXL2GV6INPT46LLIUJ32DHHZFBS5X5D",
  at: "2026-12-26T05:12:03.000Z",
  by: "GALOAO6X47QVRPJZNANUQSVIWLOXIMZWIK6FMCTTSUBF53NVUHY52EBG",
  file: bytesOf(
    "KLUv/WBMBL0eALQ1A/IKrgAAAAECA+jnY0NqnxAewDeY6Y5XST1Aj+GIYmxt2wbywt7qqdD+cgAA" +
      "AB76kyIAI0TFzIQ67lfdd9Ea7veoSiMOs9PTgoXXycr4XMkNjOM5AQII9dxUHGDhbIC/s3Y8DSF5" +
      "i5twuVGf6xbCay9Mo6Kww1+KVpa3YK5y82i4BieIKIJtpwxilMaVUrdOorKg0XdFw54AAABAmrl1" +
      "jUjR3J04LLPtVFR6dZBIpjL3IPHSVFwlab9a7p5ZSZIcVIzkHp9KwfibbGajQVvCqDzq77xVntf2" +
      "yVLgCM3HZ1xMBU0RpD7WtuE21j2wwIjKkWgJwqwsgjAahzD4+UaWfdu2CBc1BuTTUCYCNt+Mh1DY" +
      "O5mStBtVscRI0RkOoh6z7HlbYQAAZxLV9PAvFm+UOSVkAExLQDwXxC7PtyP2QBJk5BU5aznN1zuh" +
      "CPDsg1ySHC8yyeM9amI6lwKQh5Cr3dnlRn2sNXu2Ozd7DOIU5I4IRBtAjQirwFvsIOIKT7u1i0Fo" +
      "5sr9KALuwawtSWFxxuNsvVUxMuU9Weezzik1xYPE6NaV5uAV4r08nWO8L4YlWmjE1u7cAAFkBRbg" +
      "O9fn4Vi9OWgbSEqost10MzZCvFYKc5UCXu21ofHdJiWg7zUSYOhg1xh4CwoeOfqXGYa7F+jUbO5X" +
      "9P9y2aEwoq64A8+UfAAAA0xQIQQQaVuecsIE9QcPfeOtQOr0rr0avkNfPnlrRRO9DOfJQy4ABlVT" +
      "REM7mRE4Dv6Yi6CokA6xz+RPNm99vpRr7QdyQPf2JN8VxX//EUCCXEFd3S+fLJIi/wqXFItYNgKO" +
      "VrYfxt2zW+4Q5++tnjjjAoySrlLXEzrGk3IZDMSpwof1AHWJSm2F20GAEyUMG/C0CKak1gzorBzW" +
      "FE+CGEBcWman0qVWl2yEYegZzoe+Q/oEv5wmJHk+hz8xWVo1fMnaWeOF0iyxKWpFRJAlDZqHy+EU" +
      "4it8GEVl02Cmp3BI8dagOEwP0Q0pi//2NF9hMP6o1DIgFUKHzdyC/p96J2/9VhTD8Jre/ELEzACa" +
      "3Ag4FztnJNiZ81fyk9shLxKrk+1Im1y/xJNavd3YTOeqwjpVwTT9tto+OfC8gbhFp8Mv0KOrjoF1" +
      "1RV73UNYWfJkaTAIAAAAADAgQIiM0Fk9KMG+vcFPFALjkQDmQPYwYETc4rBg9uGWke0sBDNCY4Xw" +
      "YSO1zmSJN9MA5QXT7FfXM4gV/3XPcQXXMEnygSd402ig9nt4e4+Ml26PKCYwgF2EbwCBnGpWK6Bh" +
      "g+tIWKShhnygBkDATWS2D2aI7cAMWcCJ",
  ),
};

/** Opened by an account that wrote its own address in the muxed form. */
export const muxed = {
  ledger: 66195258,
  address: "GA2EMD7JZX56JAFL6CZMQTOT75EDDGK6V7MW4JD4GYIZ5X4V73RREQCA",
  at: "2026-12-26T06:49:05.000Z",
  by: "GD3ZN2T6QQMKLAGKKMWHHY4FITANVJBTREEJERHTWGWF2GSBPOSHGCLU",
  file: bytesOf(
    "KLUv/WDQCFUfANQyA/IPOgAAAAECA+gzwQpuHC4u6qOlotKH9vgf9LGIvxdzTwqb2AF/u28SRgAA" +
      "AB4h73d1vMt/1ghcfybLqD4K2iW6RPmfo5Q2BcoO9SWCLiKCBg8LR3L4mrOhkTJJ5Y+nA6Ej4QF8" +
      "vl/fUlgZyv0gAGsvY2EAAAGisRw1pTsphZX0B3KMw/aYQ61nzN40f/TbyuHqRF07FIzwsGPWAAAA" +
      "QFAO5noUqjMo/tV3mu5W7/Jr7xOg1nf0IIcw/YTx0NNRNy8GfnCqfulNq+OvNiBNR2AtfW3PgvtG" +
      "CC9l69ycsgTByohEHburl6sq1j97I7WH8M3nbpE0CmR83ELdopTA+SShPkX0JXn6yDz/4VxayVjw" +
      "9gUXG12Ru676xfUC0W/IDqIes+x5W2cTadYXghZvlFiBAAAAZABMS0D+nVW9hrEazVC6xqsw1iMh" +
      "qieBqQQnWifI1Bv5DTXPJiQEBctfPXIiBRJ7w4uulgwOYcJLagHldfhrmrhinlMiq8Bb7CDiCk+7" +
      "tYtBaObK/SgC7sGsLUlhccbjbL1VMTLlPVnns84pNcWDxOjWlebgFeK9PJ1jvC+GJVpoxNbu3AAB" +
      "ZAD3lup+hBilgMpTLHPjhUTA2qQziQiSRPOxrF0aQXukcwAABkACjCfQACgpzpwI8J+NryDinKgQ" +
      "AANTVEFSRFVTVAMyIwAehIBVnAgbIZ1Hz54CIrUAExLQnxHetwCYloCgDAvrwgoLQgA0Rg/pzfvk" +
      "gKvwsshN0/9IMZler9luJHw2EZ7flf7jEgAFAAABEWnJlkAk9TXY9hLP2yHdT1PQBtuTBtvKV13I" +
      "zRaLiROd5LAGf/8VAQ8EZP9rAJcVHFPk7avroYJlKv/6GXX/1UAnz6RPcF3NuQiNIgAAAMcAAAfQ" +
      "EUDSMwi3Ot9VL2J9BGxXSNVraARO8lNTDrVAOBaL+p/CFDpKDnWFSUB38SfKyDpSwoIzKoeY/akr" +
      "dneU4bIxxp0HQIIaHGOeFLwoV3ZZeY9sseGcWxe5WWtwzAdljDBtkD0weMZ4n/OyIdVQwo1BfeI+" +
      "CEhJqngqPQVGHc5upurZqApkAGTEjzYAAAAAS6AxTWYoEBoJUl4qdGDIyExReTzhYCg9BZ+WuXw+" +
      "QAj4wWzWd3+XdDhlJavcafKTPDXhExthALDzQ86slQFrf0PpRciwmDnraPrVrBAEZJx67sgNzwfb" +
      "p31zeTFOnuBny+dIEvc7J2yVdJabYmq7K1I8dpWglw9arf4kPPsYIMfeOxO2WNDvn4LZAK7Z/Wda" +
      "x4g7oxnOuk8ywcG7in8AQDX17PAVOUAfB5A0hFGBIfAQ+TTA5MvowQsCGQ==",
  ),
};

export const contested = {
  ...feeBumped,
  file: bytesOf(
    "KLUv/WAwB/UfAAQ4A/IKrgAAAAECA+jnY0NqnxAewDeY6Y5XST1Aj+GIYmxt2wbywt7qqdD+cgAA" +
      "AB76kyIAI0TFzIQ67lfdd9Ea7veoSiMOs9PTgoXXycr4XMkNjOM5AQII9dxUHGDhbIC/s3Y8DSF5" +
      "i5twuVGf6xbCay9Mo6Kww1+KVpa3YK5y82i4BieIKIJtpwxilMaVUrdOorKg0XdFw54AAABAmrl1" +
      "jUjR3J04LLPtVFR6dZBIpjL3IPHSVFwlab9a7p5ZSZIcVIzkHp9KwfibbGajQVvCqDzq77xVntf2" +
      "yVLgCM3HZ1xMBU0RpD7WtuE21j2wwIjKkWgJwqwsgjAahzD4+UaWfdu2CBc1BuTTUCYCNt+Mh1DY" +
      "O5mStBtVscRI0RkOoh6z7HlbYQAAZxLV9PAvAAABFm+UOSVkAExLQDwXxC7PtyP2QBJk5BU5aznN" +
      "1zuhCPDsg1ySHC8yyeM9amI6lwKQh5Cr3dnlRn2sNXu2Ozd7DOIU5I4IRBtAjQirwFvsIOIKT7u1" +
      "i0Fo5sr9KALuwawtSWFxxuNsvVUxMuU9Weezzik1xYPE6NaV5uAV4r08nWO8L4YlWmjE1u7cAAFk" +
      "BRbgO9fn4Vi9OWgbSEqost10MzZCvFYKc5UCXu21ofHdACYloO81EmDoYNcYeAsKHjn6lxmGuxfo" +
      "1GzuV/T/ctmhMKKuuAPPlHwAAANMUCEEEGlbnnLCBPUHD33jrUDq9K69Gr5DXz55a0UTvQznyUMu" +
      "AAZVU0RDO5kROA7+mIugqJAOsc/kTzZvfb6Ua+0HckD39iTfFcV//xFAglxBXd0vnyySIv8KlxSL" +
      "WDYCjla2H8bds1vuEOfvrZ444wKMkq5S1xM6xpNyGQzEqcKH9QB1iUpthdtBgBMlDBvwtAimpNYM" +
      "6Kwc1hRPghhAXFpmp9KlVpdshGHoGc6HvkP6BL+cJiR5Poc/MVlaNXzJ2lnjhdIssSlqRUSQJQ2a" +
      "h8vhFOIrfBhFZdNgpqdwSPHWoDhMD9ENKYv/9jRfYTD+qNQyIBVCh83cgv6feidv/VYUw/Ca3vxC" +
      "xMwAmtwIOBc7ZyTYmfNX8pPbIS8Sq5PtSJtcv8STWr3d2EznqsI6VcE0/bbaPjnwvIG4RafDL9Cj" +
      "q46BddUVe91DWFny/Wp7jiP6Li4hP5qtsPhANAG3yvIR4l3trSOyRDefAN4BZGkwCAAAAAAwIFDI" +
      "yMxVPQQPvot8wV71vfWcKIxDApgzmcOAEXGLw4LZh1tqtrMQzFjGCsRHRtg6kyXerAHLCya3X1zP" +
      "ICq+657jCq5hkuQDVfAmoBEwHjrc94z33d4oJiyA3cc3AEBOfVbrQAwZjDTUkA3UMAg4iMxWwQyx" +
      "GlghCyYR",
  ),
};
