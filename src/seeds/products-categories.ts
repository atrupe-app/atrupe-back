import { BASE_PRODUCTS } from './products-base';

// Os grupos de produtos da conta nova saem da própria lista de produtos
// (27/11/2026): um grupo por setor e nome, na ordem em que aparecem. Assim não
// há grupo vazio nem grupo esquecido
export const BASE_PRODUCTS_CATEGORIES = BASE_PRODUCTS.reduce<
  { name: string; sectorName: string }[]
>((groups, product) => {
  const exists = groups.some(
    (group) =>
      group.name === product.categoriaNome &&
      group.sectorName === product.setorNome,
  );
  return exists
    ? groups
    : [
        ...groups,
        { name: product.categoriaNome, sectorName: product.setorNome },
      ];
}, []);
