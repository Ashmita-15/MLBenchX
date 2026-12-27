/**
 * The 891 rows of the recorded Titanic run (466f34df), one entry per row in file order.
 *
 * Split, folds and predictions were rebuilt from that run's stored partitions with the
 * project's own splitter, seed and model, and kept only because they reproduce its stored
 * fold scores and confusion matrix exactly. Passenger names are left out.
 */

export type Row = {
  survived: boolean;
  female: boolean;
  cabinClass: number;
  /** Whole years. Null where the file has no value. */
  age: number | null;
  /** The validation fold of a training row, or null for a held-out row. */
  fold: number | null;
  /** What the selected model predicted for this row while it was held back. */
  predicted: boolean;
};

// Two hex digits per row: bit 0 survived, 1 female, 2-3 class, 4-6 fold (5 is held out), 7 predicted.
const CODES =
  "0cb78fb75c4c144c2fdb9fd74c1c9e8b5c59beaf38098f554e0f2cd4af5c3487cf1834344d0c5edf5eca3c9bbf2c1ccf" +
  "1cbe2c3c87cb0455ab3c9b0c0ca7541c445d8b4c3f2c085e183c3d5c1c0c99cf1c0ddf34db0f1c5cd72c1c5c541c3c2c" +
  "34b59b589e1c242c4c5cdf1d4c8f04ce1cbece5c3c38b40e080c08bb143d5c2d8f2c1c1cbecb480897545c049ecf5f5c" +
  "18485d4e484848970c5c2c249f5c3c0c5cbb5c2c2cddc70e241c443c8f1c344c0cc6183c5e280c899f34df252c1cab38" +
  "9f9987a75c1cdfda2c0c2c4c3d8e3c4dcf252cdb3c384c87df0887084d080c1c354c494c283ea73c183f389e48cb4858" +
  "cedf084c5c548ecb15183c1e540c8e2fc787c79b0c1d0434be482c0da7b7145d8b348fd79e180c5f2c0c4c4d144c1d2c" +
  "49bf87b748de4c545cd62507df0d2c9b3ca5c7a728a7a7a78a0c18cfcb28a7a71c3cdbcb5c874cbbbfa7bf14445c873c" +
  "54b72d2489d7181838bbab4fbd5c0c54bc5c5c0c87ba9f9f0c08ce4c2c1cd78fafd7454c1c040ed7cfa42c2c87af2c87" +
  "1c485cdb4cdb151d2c979f2c9e5848bb1d5c2e0c8e081ca92c2e5c5cb7283daecbdb089e1c2c5cbe4c0c9bdb5c4d15df" +
  "cb5c14d70e2b24488b5c5c9b5d85ab55cf45482c54252c5d04c7db5c354c14583c2c38244c8f0c0cdbdbce24180c4c9f" +
  "2c481c3f555eb7042c5d1c0c54144c5cb70cc62c1cdedebed734ab153c3d1d5c25a70c549b3cab0cb74c1cb74c4cbbb4" +
  "4c08db1c5ccfbebb54c71c87975e3e099424ab192cd9c5182c5dbf54b7b4975f5c1c484cde5c5c1e1c1d59d745bf2c0c" +
  "db97de2ddbc748342c9748550c2c4c972cde182cdb1c1c158b1c145c153c3c55abb74e2caf2c5cbb0c0e9b084c051d2c" +
  "3c5438872c0c051c45145ebb4c580e5c1c872e0ddf350c250c9f4ccb2ccf8e480c8e0854253c343c4d18282c4cc7bb54" +
  "3809283c5caf1ed58e351c2c48d80c1c2cc755af0d0c04383caf544ca755be5c4c38bb45971da714554c580c87ab3c2c" +
  "8b0c3808351cdbcf589ed75c2838483c4e950c3c4534875c2d542ccb145cbbbd5c4c9b995c285cd74c3c0db75cb724ae" +
  "4c0c3c3cba5c2b5c5c8f3c87afb7043c2c4c8f3cad245c182e242c18b7af2c5e089bd5ad5d0c44ae38c75c4c181e5c04" +
  "ae581c4cb73d24df5c3c5cc93d87afc94c4c2cc73c3c2d453c58874c4c3c4c4c28974c4c9ed7baaf97159f1c5c18b70e" +
  "58cb8b345cdd1c97341c8bcf3c4c5cd7db0c8e580c2e58c78e152c";

// Two base-36 digits per row, "__" where the age is missing.
const AGES =
  "0m120q0z0z__1i020r0e041m0k130e1j02__0v__0z0y0f0s0812__0j____14____1u0s16__0l0i0e140r__030j______" +
  "__0i070l1d0t1t__0l0s050b0m121904____0t0j0h0q0w0g0l0q0w0p____000u0m0t__0s0h0x0g__0n0o0t0k1a0q1n__" +
  "1z0n0y0y0s__0l0x110s0l__12__1b0e0m0k0h0l1y0t0o020l__0w0w1i0c__0o__190x0k1b0t0p0n0j110g0o__0m0o0j" +
  "0i0j0r0910161f0m1j14__1f0g0u____18140q0h0109__19__0s1p04010l1k0i__1e0u10____090104____1914100w0j" +
  "0j03181m__16__0o0s__0y190i020w0q0g140o0z0m0u__0v0r160w0u0g0r1f__120m0j0k0i__0z0t1n050o__18080j0x" +
  "____0t0m0u180p0o111i__0t1q0u150t__0u0z1e__031g14__100g0p1m0z__0p1511__1r19__070z1t0s0g0j__0x0u0m" +
  "160m0q0j100o0o__0n02__1e____0j____00__0h0u0u0o0i0q0s170q0o1i0v140m0r0u0m__101p100v0g__19120g____" +
  "0t151919020o0s0p100o14__03160n__0f0p__0s0m12____140t190z__0u1o____0o0p0i0j0m03__0m0r0k0j16010w0z" +
  "__0i0110__0h100l0s0n0o0m0v1a0n0s130q0l0s0k0y1f030l______0x__18__0y0i0u0a__0l0t0s0i__0s0j__0w0s__" +
  "160h1e0e0l0o1s0v190k0p0s__040d0y051g10__0u1d__0t1t__1e__1c0y1b1c__12__1k__00__120x0n0m__0y0t0m02" +
  "09__1e1r0p__0z1m0u09__0l1j1z0l__1i__0p0o0h0l__110g0i0x__0s0q0t__101i0o1b0y__100w0u0m__18__141e__" +
  "130n02__0h__0u07190u__0m10090b0w1e1s0j__0x080h0r__0m0m1q1c__1310__140s____0o0j0t__0w1q1h10__0g0j" +
  "0y13__0w0p131i10__0i1b1o0m__0z1g1b__1110__1d__1d0o____180z100u0r0m1413______0z0o0y0q040q0r160k0l" +
  "0l1p1l0l0q__281f0w__090s0w0v15__0k0o02__001c0j1k__0n__0i0l__0i0o__0w0n1m1e141b100k0w0p__17__140v" +
  "1y0v__0i0o0i1710__0r0k0e1o0p0e0j0i0f0v04__0p1o1g18__1d160i0z0i0p0q1319160m__0o__1c0t1g0j120r__0x" +
  "060h0y1e0r0k0u__0p0p0t0b__0n0n0s1c0z______100l0o0v1y0g0u0j0v04060x0n1c000s0i0y0x__150k100g1f__0u" +
  "__0w0o1c1l__1i0i__05__170d0h0t__0p0p0i08011a__0g____0p131d0v0u0u0y0v0b000r0v130i130x0q130z060u__" +
  "0n0v170a1g0r120r02____01__1q0f00__0n0i130l__0w__0k0g0u0y0h16__0z0s__0422090g180i191f0o__150l1c__" +
  "0o160r0v__040q1b0x1b0s0f0k0j__1k0p0x0m0s0p130r0j__0q0w";

export const ROWS: Row[] = Array.from({ length: CODES.length / 2 }, (_, index) => {
  const code = parseInt(CODES.slice(index * 2, index * 2 + 2), 16);
  const age = AGES.slice(index * 2, index * 2 + 2);
  const group = (code >> 4) & 7;
  return {
    survived: (code & 1) === 1,
    female: (code & 2) === 2,
    cabinClass: (code >> 2) & 3,
    age: age === "__" ? null : parseInt(age, 36),
    fold: group === 5 ? null : group,
    predicted: (code & 128) === 128,
  };
});
