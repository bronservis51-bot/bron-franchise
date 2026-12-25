import { plural } from '../../platform/dates';

const units = {
  piece: ['штука','штуки','штук','adet'],
  set: ['комплект','комплекта','комплектов','set'],
  pack: ['упаковка','упаковки','упаковок','paket'],
} as const;

export type Unit = keyof typeof units;
export const positiveInteger = (value:string) => /^[1-9][0-9]*$/.test(value);

export function openingQuantity(item: { quantity:string; unit:Unit | null; fixed:boolean }, size:string, language:string) {
  if (!item.unit) return item.quantity;
  const total = BigInt(item.quantity) * (item.fixed ? 1n : BigInt(size));
  const [one,few,many,tr] = units[item.unit];
  return total + ' ' + (language === 'tr' ? tr : plural(Number(total % 100n),one,few,many));
}
