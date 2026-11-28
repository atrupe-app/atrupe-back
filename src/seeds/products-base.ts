// Base de produtos da conta nova (Maicol, 27/11/2026): 13 setores e 178
// produtos, do jeito que o cliente vende. O grupo é o tipo de trabalho onde o
// setor junta vários (em Impressão: Solvente, UV, Sublimação, DTF, Recorte, Flexografia).
// Vale só para contas novas; as que já existem não são alteradas.
// A lista vem das regras (base-inicial-start-nos-setores-de-hoje.md).

interface DimensionsType {
  largura?: number;
  altura?: number;
  duracao?: number;
  comprimento?: number;
  distancia?: number;
  peso?: number;
}

interface ProductItemType {
  nome: string;
  tipo:
    | 'AREA'
    | 'UNITY'
    | 'DURATION'
    | 'LENGTH'
    | 'WEIGHT'
    | 'CAPACITY'
    | 'DISTANCE';
  dimensoes: DimensionsType | null;
  precoVenda?: number;
  precoUnitario?: number;
}

export interface ProductType {
  nome: string;
  codigo: string;
  setorNome: string;
  categoriaNome: string;
  etapasProducao: string[];
  produto: ProductItemType[];
  imageUrl?: string;
}

type Unit = 'm2' | 'm' | 'un' | 'h' | 'km' | 'kg';

// Todo produto nasce com R$ 100,00 (decidido em 17/11/2026): não há como
// saber o preço de cada empresa, e a pessoa edita o que vende
const PRICE = 10000;

// A medida padrão de cada unidade, na unidade bruta do cadastro, e o preço
// por unidade bruta: 1 m² (mm × mm), 1 m (mm), 1 h (s), 1 km (m) e 1 kg (mg)
const UNIT_ITEM: Record<Unit, Omit<ProductItemType, 'nome'>> = {
  m2: {
    tipo: 'AREA',
    dimensoes: { largura: 1000, altura: 1000 },
    precoVenda: PRICE,
    precoUnitario: PRICE / 1_000_000,
  },
  m: {
    tipo: 'LENGTH',
    dimensoes: { comprimento: 1000 },
    precoVenda: PRICE,
    precoUnitario: PRICE / 1000,
  },
  un: {
    tipo: 'UNITY',
    dimensoes: null,
    precoVenda: PRICE,
    precoUnitario: PRICE,
  },
  h: {
    tipo: 'DURATION',
    dimensoes: { duracao: 3600 },
    precoVenda: PRICE,
    precoUnitario: PRICE / 3600,
  },
  km: {
    tipo: 'DISTANCE',
    dimensoes: { distancia: 1000 },
    precoVenda: PRICE,
    precoUnitario: PRICE / 1000,
  },
  kg: {
    tipo: 'WEIGHT',
    dimensoes: { peso: 1_000_000 },
    precoVenda: PRICE,
    precoUnitario: PRICE / 1_000_000,
  },
};

// As imagens dos produtos que a base anterior já tinha
const IMAGES: Record<string, string> = {
  ADBLK:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/adesivo-branco-backlight-vinil-branco-backlight-sem-acabamento-4x0-16492417851524456276624d6eb91daf5-5776bb6d-2a74-4cd1-a236-3efcfbbb533a.png',
  ADBRL:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/brilho-ba36a417-59ae-4ee9-9a1d-9bdd76d3b599.jpg',
  ADFOS:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/Fosco-27c8344e-207b-4d57-8a70-a7a2ebc7c3b6.jpg',
  ADJAT:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/jateado-c2ff2c7c-6365-4127-add9-c44f327eb0a7.jpg',
  ADPER:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/perfurado-a7c91637-d22d-4c12-9a70-aeda3f6f5711.jpeg',
  ADREC:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/8c2592fba1-a3e95633-7ac0-4770-926a-eaf08f833e87.webp',
  ADREF:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/refletivo-8494e9ca-4b4f-46a3-9659-e3b928856804.jpg',
  ADTIM:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/whatsapp-image-2023-02-06-at-13-56-221-79d718dd384d0dd1ef16757028500224-640-0-a3f4addd-1c2f-4d7c-80a9-810f483f4582.jpeg',
  APOS: 'https://files-atrupe.s3.us-east-1.amazonaws.com/ima4-017c40f2-1352-47fa-8149-e63f466c8f1f.jpg',
  BACA4:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/bolsaacrilico-ca511ccc-be5d-4699-bebc-518f103cf711.png',
  BANER:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/banner-e06b1689-72fa-4cfb-834c-e60f0ab6af23.jpg',
  CARTV:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/card1-099ea8cf-9651-46b8-b9f6-98aaf5dbad57.jpg',
  CAVIL:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/cavalete-b47e9b03-f1f8-4332-aecd-f336507f6036.png',
  CRIAC:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/criacao-510dbfbb-973f-4f70-9fba-1c429acfd65f.jpg',
  DISA6:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/displayacrilicoa6-02a76e42-6d4b-4c23-8cc8-ebb9d4ae6b73.jpg',
  INSTL:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/instalac%C3%83%C2%8C%C3%82%C2%A7ao-e808ca5a-0f05-4db9-a843-c7b9ec900657.jpg',
  LOBIL:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/D_NQ_NP_2X_865246-MLB77648176491_072024-F-5c45fc85-043d-49b1-b2ec-493220619cce.webp',
  LOIMP:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/lona-impressa-com-verniz-m-lona-brilho-sem-acabamento-4x0-16053619178456226045fafe0fd2cb3a-1e1a3b4c-7e69-40ec-adab-3e0e9a4098ae.jpg',
  LTCXG:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/letragalva-d9865673-0095-4778-ae87-3e579896c269.jpg',
  LTCXI:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/inox-6d077247-5a8c-4351-a2d3-fb06742ead03.webp',
  LTP10:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/pvc-82118e5e-6fc9-491c-a81d-b4e01f2bee94.jpg',
  LTP20:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/D_NQ_NP_2X_738108-MLB88638185903_072025-F-980137e6-80bd-42ab-86a8-3f0f5236d5cd.webp',
  PNACM:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/acm-aa066330-260f-4c7a-bedb-1a151cfb1f4a.jpg',
  PNBLT:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/back-f5d79c2e-f1c5-458c-9541-6b312310bcb6.jpg',
  PNFLT:
    'https://files-atrupe.s3.us-east-1.amazonaws.com/FRONT-f1cb6574-89d3-4aeb-9d3e-e71162cf401b.jpg',
};

// código, setor, grupo, produto, unidade, etapas (os setores por onde passa)
type Row = [string, string, string, string, Unit, string[]];

// prettier-ignore
const ROWS: Row[] = [
  // Criação
  ['CRIAC', 'Criação', 'Serviços de criação', 'Criação de arte', 'h', ['Criação']],
  ['CRI001', 'Criação', 'Serviços de criação', 'Criação de logotipo', 'un', ['Criação']],
  ['CRI002', 'Criação', 'Serviços de criação', 'Vetorização de logotipo', 'un', ['Criação']],
  ['CRI003', 'Criação', 'Serviços de criação', 'Ajuste e fechamento de arquivo', 'un', ['Criação']],
  ['CRI004', 'Criação', 'Serviços de criação', 'Projeto de fachada (layout)', 'un', ['Criação']],
  // Impressão
  ['LOIMP', 'Impressão', 'Solvente', 'Lona impressa', 'm2', ['Impressão']],
  ['LOBIL', 'Impressão', 'Solvente', 'Lona impressa com bainha e ilhós', 'm2', ['Impressão', 'Produção']],
  ['IMP001', 'Impressão', 'Solvente', 'Lona backlight impressa', 'm2', ['Impressão']],
  ['BANER', 'Impressão', 'Solvente', 'Banner com bastão e cordão', 'm2', ['Impressão', 'Produção']],
  ['IMP002', 'Impressão', 'Solvente', 'Faixa em lona', 'm2', ['Impressão', 'Produção']],
  ['ADBRL', 'Impressão', 'Solvente', 'Adesivo vinil brilho impresso', 'm2', ['Impressão']],
  ['ADFOS', 'Impressão', 'Solvente', 'Adesivo vinil fosco impresso', 'm2', ['Impressão']],
  ['ADTIM', 'Impressão', 'Solvente', 'Adesivo transparente impresso', 'm2', ['Impressão']],
  ['ADPER', 'Impressão', 'Solvente', 'Adesivo perfurado impresso', 'm2', ['Impressão']],
  ['ADBLK', 'Impressão', 'Solvente', 'Adesivo blackout impresso', 'm2', ['Impressão']],
  ['IMP003', 'Impressão', 'Solvente', 'Adesivo impresso com laminação', 'm2', ['Impressão', 'Produção']],
  ['IMP004', 'Impressão', 'Solvente', 'Placa PS com adesivo impresso', 'm2', ['Impressão', 'Produção']],
  ['IMP005', 'Impressão', 'Solvente', 'Placa PVC com adesivo impresso', 'm2', ['Impressão', 'Produção']],
  ['IMP006', 'Impressão', 'Solvente', 'Tecido impresso (lycra, oxford)', 'm2', ['Impressão']],
  ['IMP007', 'Impressão', 'Solvente', 'Papel outdoor (folhas de outdoor)', 'm2', ['Impressão']],
  ['IMP008', 'Impressão', 'Solvente', 'Tela canvas impressa', 'm2', ['Impressão', 'Produção']],
  ['IMP009', 'Impressão', 'Solvente', 'Porta-banner', 'un', []],
  ['IMP010', 'Impressão', 'Solvente', 'Roll-up com impressão', 'un', ['Impressão']],
  ['IMP011', 'Impressão', 'Solvente', 'X-banner com impressão', 'un', ['Impressão']],
  ['IMP012', 'Impressão', 'UV', 'Placa PS impressa', 'm2', ['Impressão']],
  ['IMP013', 'Impressão', 'UV', 'Placa PVC expandido impressa', 'm2', ['Impressão']],
  ['IMP014', 'Impressão', 'UV', 'Placa ACM impressa', 'm2', ['Impressão']],
  ['IMP015', 'Impressão', 'UV', 'Placa acrílico impressa', 'm2', ['Impressão']],
  ['IMP016', 'Impressão', 'UV', 'Placa MDF impressa', 'm2', ['Impressão']],
  ['IMP017', 'Impressão', 'UV', 'Placa de sinalização (NBR)', 'un', ['Impressão']],
  ['IMP018', 'Impressão', 'UV', 'Impressão UV em brinde', 'un', ['Impressão']],
  ['IMP019', 'Impressão', 'UV', 'Adesivo UV DTF', 'm', ['Impressão']],
  ['IMP020', 'Impressão', 'Sublimação', 'Tecido sublimado', 'm2', ['Impressão']],
  ['IMP021', 'Impressão', 'Sublimação', 'Testeira de tecido', 'm2', ['Impressão', 'Confecção']],
  ['IMP022', 'Impressão', 'Sublimação', 'Backdrop de tecido com estrutura', 'm2', ['Impressão', 'Confecção']],
  ['IMP023', 'Impressão', 'Sublimação', 'Wind banner com base', 'un', ['Impressão']],
  ['IMP024', 'Impressão', 'Sublimação', 'Refil de wind banner (só o tecido)', 'un', ['Impressão', 'Confecção']],
  ['IMP025', 'Impressão', 'Sublimação', 'Camiseta sublimada', 'un', ['Impressão', 'Confecção']],
  ['IMP026', 'Impressão', 'Sublimação', 'Uniforme esportivo sublimado', 'un', ['Impressão', 'Confecção']],
  ['IMP027', 'Impressão', 'Sublimação', 'Caneca sublimada branca', 'un', ['Impressão']],
  ['IMP028', 'Impressão', 'Sublimação', 'Caneca mágica', 'un', ['Impressão']],
  ['IMP029', 'Impressão', 'Sublimação', 'Almofada sublimada', 'un', ['Impressão']],
  ['IMP030', 'Impressão', 'Sublimação', 'Mouse pad sublimado', 'un', ['Impressão']],
  ['IMP031', 'Impressão', 'Sublimação', 'Azulejo sublimado', 'un', ['Impressão']],
  ['IMP032', 'Impressão', 'DTF', 'DTF impresso (por metro)', 'm', ['Impressão']],
  ['IMP033', 'Impressão', 'DTF', 'Aplicação de transfer em peça', 'un', ['Impressão']],
  ['IMP034', 'Impressão', 'DTF', 'Camiseta com estampa DTF', 'un', ['Impressão']],
  ['ADREC', 'Impressão', 'Recorte', 'Adesivo recortado', 'm2', ['Impressão']],
  ['IMP035', 'Impressão', 'Recorte', 'Letreiro em adesivo recortado', 'm2', ['Impressão']],
  ['ADJAT', 'Impressão', 'Recorte', 'Adesivo jateado recortado', 'm2', ['Impressão']],
  ['ADREF', 'Impressão', 'Recorte', 'Adesivo refletivo recortado', 'm2', ['Impressão']],
  ['IMP036', 'Impressão', 'Recorte', 'Adesivo impresso com recorte de contorno', 'm2', ['Impressão']],
  ['IMP037', 'Impressão', 'Recorte', 'Display de papelão recortado', 'un', ['Impressão']],
  ['IMP038', 'Impressão', 'Recorte', 'Placa PS recortada em formato', 'm2', ['Impressão']],
  ['IMP039', 'Impressão', 'Recorte', 'Envelopamento de veículo', 'm2', ['Impressão', 'Instalação']],
  ['IMP040', 'Impressão', 'Recorte', 'Adesivação de frota', 'm2', ['Impressão', 'Instalação']],
  ['IMP041', 'Impressão', 'Flexografia', 'Rótulo adesivo em bobina — milheiro', 'un', ['Impressão', 'Produção']],
  ['IMP042', 'Impressão', 'Flexografia', 'Etiqueta adesiva em bobina — milheiro', 'un', ['Impressão', 'Produção']],
  ['IMP043', 'Impressão', 'Flexografia', 'Etiqueta em branco (para impressão térmica) — milheiro', 'un', ['Impressão']],
  ['IMP044', 'Impressão', 'Flexografia', 'Embalagem flexível impressa', 'kg', ['Impressão']],
  ['IMP045', 'Impressão', 'Flexografia', 'Sacola plástica impressa — milheiro', 'un', ['Impressão']],
  ['IMP046', 'Impressão', 'Flexografia', 'Clichê de flexografia (por cor)', 'un', ['Impressão']],
  // CNC
  ['CNC001', 'CNC', 'Laser', 'Corte de acrílico a laser', 'm2', ['CNC']],
  ['CNC002', 'CNC', 'Laser', 'Corte de MDF a laser', 'm2', ['CNC']],
  ['CNC003', 'CNC', 'Laser', 'Gravação a laser (CO₂: madeira, acrílico, couro)', 'un', ['CNC']],
  ['CNC004', 'CNC', 'Laser', 'Gravação em metal (fiber)', 'un', ['CNC']],
  ['CNC005', 'CNC', 'Laser', 'Placa de identificação gravada', 'un', ['CNC']],
  ['CNC006', 'CNC', 'Laser', 'Placa de inox gravada (fiber)', 'un', ['CNC']],
  ['BACA4', 'CNC', 'Laser', 'Bolsa de acrílico A4', 'un', ['CNC']],
  ['DISA6', 'CNC', 'Laser', 'Display de acrílico A6', 'un', ['CNC']],
  ['CNC007', 'CNC', 'Laser', 'Letra em acrílico', 'm2', ['CNC']],
  ['CNC008', 'CNC', 'Laser', 'Chaveiro de acrílico', 'un', ['CNC']],
  ['CNC009', 'CNC', 'Laser', 'Troféu de acrílico', 'un', ['CNC']],
  ['CNC010', 'CNC', 'Laser', 'Brinde metálico gravado (caneta, squeeze, faca)', 'un', ['CNC']],
  ['LTP10', 'CNC', 'Router', 'Letra caixa PVC 10 mm', 'm2', ['CNC']],
  ['LTP20', 'CNC', 'Router', 'Letra caixa PVC 20 mm', 'm2', ['CNC']],
  ['CNC011', 'CNC', 'Router', 'Corte de ACM', 'm2', ['CNC']],
  ['CNC012', 'CNC', 'Router', 'Letra em MDF', 'm2', ['CNC']],
  ['CNC013', 'CNC', 'Router', 'Corte de MDF', 'm2', ['CNC']],
  ['CNC014', 'CNC', 'Impressão 3D', 'Peça impressa em 3D', 'un', ['CNC']],
  ['CNC015', 'CNC', 'Impressão 3D', 'Impressão 3D por hora de máquina', 'h', ['CNC']],
  ['CNC016', 'CNC', 'Impressão 3D', 'Letra em impressão 3D', 'un', ['CNC', 'Pintura']],
  ['CNC017', 'CNC', 'Impressão 3D', 'Logotipo em relevo (3D)', 'un', ['CNC', 'Pintura']],
  ['CNC018', 'CNC', 'Impressão 3D', 'Protótipo ou maquete', 'un', ['CNC']],
  ['CNC019', 'CNC', 'Impressão 3D', 'Miniatura ou troféu 3D', 'un', ['CNC', 'Pintura']],
  // Serralheria
  ['SER001', 'Serralheria', 'Serralheria', 'Estrutura metálica para placa', 'm2', ['Serralheria']],
  ['CAVIL', 'Serralheria', 'Serralheria', 'Cavalete', 'm2', ['Criação', 'Serralheria', 'Impressão', 'Instalação']],
  ['PNACM', 'Serralheria', 'Serralheria', 'Painel ACM com estrutura', 'm2', ['Serralheria', 'Instalação']],
  ['PNFLT', 'Serralheria', 'Serralheria', 'Painel front light', 'm2', ['Serralheria', 'Impressão', 'Instalação']],
  ['PNBLT', 'Serralheria', 'Serralheria', 'Painel backlight', 'm2', ['Serralheria', 'Impressão', 'Instalação']],
  ['SER002', 'Serralheria', 'Serralheria', 'Testeira em ACM', 'm2', ['Serralheria', 'Instalação']],
  ['LTCXG', 'Serralheria', 'Serralheria', 'Letra caixa galvanizada com pintura', 'm2', ['Serralheria', 'Pintura']],
  ['LTCXI', 'Serralheria', 'Serralheria', 'Letra caixa inox', 'm2', ['Serralheria']],
  ['SER003', 'Serralheria', 'Serralheria', 'Chapa de ACM', 'un', ['Serralheria']],
  ['SER004', 'Serralheria', 'Serralheria', 'Chapa galvanizada', 'un', ['Serralheria']],
  ['SER005', 'Serralheria', 'Serralheria', 'Barra de metalon', 'm', ['Serralheria']],
  ['SER006', 'Serralheria', 'Serralheria', 'Totem', 'un', ['Serralheria', 'Pintura', 'Instalação']],
  ['SER007', 'Serralheria', 'Elétrica e iluminação', 'Neon de LED', 'm', ['Serralheria']],
  ['SER008', 'Serralheria', 'Elétrica e iluminação', 'Iluminação de letra caixa (módulos de LED)', 'un', ['Serralheria']],
  ['SER009', 'Serralheria', 'Elétrica e iluminação', 'Instalação elétrica de luminoso', 'h', ['Serralheria', 'Instalação']],
  ['SER010', 'Serralheria', 'Esquadrias', 'Janela de alumínio', 'm2', ['Serralheria', 'Instalação']],
  ['SER011', 'Serralheria', 'Esquadrias', 'Janela basculante', 'm2', ['Serralheria', 'Instalação']],
  ['SER012', 'Serralheria', 'Esquadrias', 'Porta de alumínio', 'm2', ['Serralheria', 'Instalação']],
  ['SER013', 'Serralheria', 'Esquadrias', 'Porta de enrolar', 'm2', ['Serralheria', 'Instalação']],
  // Gráfica Rápida
  ['APOS', 'Gráfica Rápida', 'Gráfica rápida', 'Impressão A4 colorida', 'un', ['Gráfica Rápida']],
  ['GRA001', 'Gráfica Rápida', 'Gráfica rápida', 'Impressão A4 preto e branco', 'un', ['Gráfica Rápida']],
  ['GRA002', 'Gráfica Rápida', 'Gráfica rápida', 'Impressão A3 colorida', 'un', ['Gráfica Rápida']],
  ['GRA003', 'Gráfica Rápida', 'Gráfica rápida', 'Cartão de visita 4×0 — cento', 'un', ['Gráfica Rápida', 'Produção']],
  ['GRA004', 'Gráfica Rápida', 'Gráfica rápida', 'Cartão de visita 4×4 — cento', 'un', ['Gráfica Rápida', 'Produção']],
  ['GRA005', 'Gráfica Rápida', 'Gráfica rápida', 'Cartão de visita 4×4 com laminação fosca — cento', 'un', ['Gráfica Rápida', 'Produção']],
  ['CARTV', 'Gráfica Rápida', 'Gráfica rápida', 'Cartão de visita 4×4 — milheiro', 'un', []],
  ['GRA006', 'Gráfica Rápida', 'Gráfica rápida', 'Panfleto A5 — cento', 'un', ['Gráfica Rápida', 'Produção']],
  ['GRA007', 'Gráfica Rápida', 'Gráfica rápida', 'Panfleto A6 — cento', 'un', ['Gráfica Rápida', 'Produção']],
  ['GRA008', 'Gráfica Rápida', 'Gráfica rápida', 'Folder', 'un', ['Gráfica Rápida', 'Produção']],
  ['GRA009', 'Gráfica Rápida', 'Gráfica rápida', 'Panfleto — milheiro', 'un', []],
  ['GRA010', 'Gráfica Rápida', 'Gráfica rápida', 'Convite', 'un', ['Gráfica Rápida', 'Produção']],
  ['GRA011', 'Gráfica Rápida', 'Gráfica rápida', 'Cardápio', 'un', ['Gráfica Rápida', 'Produção']],
  ['GRA012', 'Gráfica Rápida', 'Gráfica rápida', 'Adesivo em folha A3', 'un', ['Gráfica Rápida', 'Impressão']],
  ['GRA013', 'Gráfica Rápida', 'Gráfica rápida', 'Etiqueta adesiva em folha', 'un', ['Gráfica Rápida', 'Impressão']],
  ['GRA014', 'Gráfica Rápida', 'Gráfica rápida', 'Carimbo', 'un', []],
  ['GRA015', 'Gráfica Rápida', 'Gráfica rápida', 'Calendário', 'un', []],
  ['GRA016', 'Gráfica Rápida', 'Gráfica rápida', 'Ímã de geladeira', 'un', []],
  ['GRA017', 'Gráfica Rápida', 'Gráfica rápida', 'Crachá em PVC', 'un', []],
  ['GRA018', 'Gráfica Rápida', 'Gráfica rápida', 'Encadernação espiral', 'un', ['Gráfica Rápida']],
  ['GRA019', 'Gráfica Rápida', 'Gráfica rápida', 'Plastificação', 'un', ['Gráfica Rápida']],
  ['GRA020', 'Gráfica Rápida', 'Offset', 'Cartão de visita 4×0 — milheiro', 'un', ['Gráfica Rápida', 'Produção']],
  ['GRA021', 'Gráfica Rápida', 'Offset', 'Cartão de visita 4×4 — milheiro (offset)', 'un', ['Gráfica Rápida', 'Produção']],
  ['GRA022', 'Gráfica Rápida', 'Offset', 'Panfleto 10×15 — milheiro', 'un', ['Gráfica Rápida', 'Produção']],
  ['GRA023', 'Gráfica Rápida', 'Offset', 'Folder — milheiro', 'un', ['Gráfica Rápida', 'Produção']],
  ['GRA024', 'Gráfica Rápida', 'Offset', 'Papel timbrado — milheiro', 'un', ['Gráfica Rápida']],
  ['GRA025', 'Gráfica Rápida', 'Offset', 'Envelope — milheiro', 'un', ['Gráfica Rápida', 'Produção']],
  ['GRA026', 'Gráfica Rápida', 'Offset', 'Pasta com orelha — milheiro', 'un', ['Gráfica Rápida', 'Produção']],
  ['GRA027', 'Gráfica Rápida', 'Offset', 'Bloco (receituário, pedido)', 'un', ['Gráfica Rápida', 'Produção']],
  ['GRA028', 'Gráfica Rápida', 'Offset', 'Caixa — milheiro', 'un', ['Gráfica Rápida', 'Produção']],
  ['GRA029', 'Gráfica Rápida', 'Offset', 'Tag — milheiro', 'un', ['Gráfica Rápida', 'Produção']],
  // Produção
  ['PRO001', 'Produção', 'Brindes', 'Caneta personalizada', 'un', ['Produção']],
  ['PRO002', 'Produção', 'Brindes', 'Caneca personalizada', 'un', ['Produção']],
  ['PRO003', 'Produção', 'Brindes', 'Squeeze personalizado', 'un', ['Produção']],
  ['PRO004', 'Produção', 'Brindes', 'Chaveiro personalizado', 'un', ['Produção']],
  ['PRO005', 'Produção', 'Brindes', 'Agenda ou caderno personalizado', 'un', ['Produção']],
  ['PRO006', 'Produção', 'Brindes', 'Gravação em tampografia', 'un', ['Produção']],
  ['PRO007', 'Produção', 'Serviços', 'Remoção de adesivo', 'm2', ['Produção']],
  ['PRO008', 'Produção', 'Serviços', 'Aplicação de adesivo (cliente traz o material)', 'm2', ['Produção']],
  ['PRO009', 'Produção', 'Serviços', 'Troca de lona em painel', 'm2', ['Produção', 'Instalação']],
  ['PRO010', 'Produção', 'Serviços', 'Reforma de placa', 'un', ['Produção']],
  ['PRO011', 'Produção', 'Serviços', 'Manutenção de fachada ou luminoso', 'h', ['Produção', 'Instalação']],
  ['PRO012', 'Produção', 'Serviços', 'Montagem', 'h', ['Produção']],
  // Confecção
  ['CON001', 'Confecção', 'Camisetas e agasalhos', 'Camiseta', 'un', ['Confecção']],
  ['CON002', 'Confecção', 'Camisetas e agasalhos', 'Camiseta polo', 'un', ['Confecção']],
  ['CON003', 'Confecção', 'Camisetas e agasalhos', 'Moletom', 'un', ['Confecção']],
  ['CON004', 'Confecção', 'Uniformes', 'Uniforme profissional', 'un', ['Confecção']],
  ['CON005', 'Confecção', 'Uniformes', 'Avental', 'un', ['Confecção']],
  ['CON006', 'Confecção', 'Acessórios', 'Boné', 'un', ['Confecção']],
  ['CON007', 'Confecção', 'Acessórios', 'Ecobag de tecido', 'un', ['Confecção']],
  ['CON008', 'Confecção', 'Tecidos', 'Tecido (venda por metro)', 'm', ['Confecção']],
  ['CON009', 'Confecção', 'Tecidos', 'Tecido cortado e costurado sob medida', 'm2', ['Confecção']],
  // Serigrafia
  ['SRG001', 'Serigrafia', 'Estamparia', 'Camiseta serigrafia 1 cor', 'un', ['Serigrafia']],
  ['SRG002', 'Serigrafia', 'Estamparia', 'Camiseta serigrafia 2 cores', 'un', ['Serigrafia']],
  ['SRG003', 'Serigrafia', 'Estamparia', 'Ecobag serigrafada', 'un', ['Serigrafia']],
  ['SRG004', 'Serigrafia', 'Estamparia', 'Adesivo serigrafado', 'un', ['Serigrafia']],
  ['SRG005', 'Serigrafia', 'Estamparia', 'Gravação de tela (matriz)', 'un', ['Serigrafia']],
  // Instalação
  ['INSTL', 'Instalação', 'Serviços de instalação', 'Instalação', 'h', ['Instalação']],
  ['INS001', 'Instalação', 'Serviços de instalação', 'Aplicação de adesivo no local', 'm2', ['Instalação']],
  ['INS002', 'Instalação', 'Serviços de instalação', 'Instalação em altura', 'h', ['Instalação']],
  ['INS003', 'Instalação', 'Serviços de instalação', 'Visita técnica', 'un', ['Instalação']],
  ['INS004', 'Instalação', 'Serviços de instalação', 'Instalação terceirizada', 'un', ['Instalação']],
  // Marcenaria
  ['MAR001', 'Marcenaria', 'Displays e expositores', 'Display de MDF', 'un', ['Marcenaria']],
  ['MAR002', 'Marcenaria', 'Displays e expositores', 'Expositor de produtos', 'un', ['Marcenaria']],
  ['MAR003', 'Marcenaria', 'Ponto de venda', 'Balcão promocional', 'un', ['Marcenaria', 'Impressão']],
  ['MAR004', 'Marcenaria', 'Ponto de venda', 'Stand (montagem)', 'm2', ['Marcenaria', 'Instalação']],
  // Pintura
  ['PIN001', 'Pintura', 'Serviços de pintura', 'Pintura automotiva (PU)', 'm2', ['Pintura']],
  ['PIN002', 'Pintura', 'Serviços de pintura', 'Pintura eletrostática', 'm2', ['Pintura']],
  ['PIN003', 'Pintura', 'Serviços de pintura', 'Pintura de estrutura metálica', 'm2', ['Pintura']],
  // Locação de Painéis
  ['LOC001', 'Locação de Painéis', 'Locação', 'Outdoor — bissemana (14 dias)', 'un', ['Locação de Painéis']],
  ['LOC002', 'Locação de Painéis', 'Locação', 'Painel de LED — período', 'un', ['Locação de Painéis']],
  ['LOC003', 'Locação de Painéis', 'Locação', 'Front light — mês', 'un', ['Locação de Painéis']],
  // Frota
  ['FRO001', 'Frota', 'Deslocamento', 'Deslocamento', 'km', ['Frota']],
  ['FRO002', 'Frota', 'Deslocamento', 'Entrega', 'un', ['Frota']],
];

export const BASE_PRODUCTS: ProductType[] = ROWS.map(
  ([codigo, setorNome, categoriaNome, nome, unit, etapasProducao]) => ({
    nome,
    codigo,
    setorNome,
    categoriaNome,
    etapasProducao,
    imageUrl: IMAGES[codigo],
    produto: [{ nome, ...UNIT_ITEM[unit] }],
  }),
);
