import { createHash } from 'crypto';

/**
 * Os Termos de Uso do teste gratuito, que a pessoa aceita no primeiro passo do
 * cadastro. São separados dos Termos de Contratação (tabela `contracts`), que
 * valem a partir da contratação.
 *
 * Texto inicial de 09/12/2026, escrito para a revisão do advogado da Atrupe.
 * Mudou o texto, suba a versão: o aceite guarda a versão e o hash do texto
 * aceito, e o cadastro recusa uma versão que não seja a vigente.
 *
 * Versão 2 (09/12/2026): o item 1.4, sobre o beta, em que a conta nova começa.
 * A versão 1, sem ele, foi ao ar no beta antes desta, sobre o mesmo banco.
 */
export const TRIAL_TERMS_VERSION = 2;

export const TRIAL_TERMS_TITLE = 'Termos de Uso do Teste Gratuito do Atrupe';

export const TRIAL_TERMS_HTML = `
<h2>1. O teste gratuito</h2>
<p>1.1. O teste gratuito dá acesso, por tempo limitado, a parte dos recursos do Atrupe, para que a empresa cadastrada avalie se o sistema serve à sua própria operação.</p>
<p>1.2. O teste é pessoal e intransferível: vale para a empresa informada no cadastro e para as pessoas que ela incluir como usuárias.</p>
<p>1.3. Ao contratar um plano, passam a valer também os Termos de Contratação do Atrupe.</p>
<p>1.4. Enquanto houver o beta do Atrupe, a conta nova começa nele: entra pelo endereço do beta e recebe os novos recursos e melhorias antes da publicação para todos, sobre os mesmos dados. Os recursos do beta podem mudar durante o teste. A ATRUPE pode levar a conta para o endereço de sempre a qualquer momento, e o que foi feito no beta continua nos dados.</p>

<h2>2. O que não é permitido</h2>
<p>2.1. Durante o teste e depois dele, é proibido:</p>
<ol type="a">
<li>usar o teste em nome de empresa que desenvolva, venda ou pretenda vender sistema concorrente ao Atrupe, ou a serviço de uma, inclusive por meio de terceiros, consultores ou contas de outras pessoas;</li>
<li>usar o acesso para análise competitiva, comparação de funcionalidades para fins comerciais ou coleta de informações sobre o Atrupe para desenvolver, aprimorar ou divulgar outro produto;</li>
<li>copiar, reproduzir ou imitar telas, fluxos, textos, cálculos, organização das funcionalidades e demais elementos do Atrupe;</li>
<li>fazer engenharia reversa, descompilar ou tentar obter o código-fonte, a estrutura interna ou as regras de cálculo do sistema;</li>
<li>acessar o sistema por robôs, scripts, navegadores automatizados, extração automatizada de dados ou ferramentas de inteligência artificial que naveguem, capturem ou analisem as telas;</li>
<li>gravar ou capturar telas em série para reproduzir o sistema, ou repassar essas capturas a terceiros;</li>
<li>compartilhar o acesso com pessoas fora da empresa cadastrada;</li>
<li>informar dados falsos ou de outra empresa no cadastro.</li>
</ol>

<h2>3. Análise e bloqueio preventivo</h2>
<p>3.1. Para proteger o sistema, a Atrupe analisa sinais de uso das contas em teste, como o navegador e o endereço IP de acesso, o celular e o e-mail informados, a repetição de cadastros e o modo de navegação pelas telas.</p>
<p>3.2. Diante de sinal de uso contrário a estes Termos, a Atrupe pode suspender o acesso de forma preventiva, sem aviso prévio. A empresa pode pedir a revisão pelo canal de suporte indicado na tela de bloqueio, e a Atrupe libera o acesso quando a suspeita não se confirmar.</p>
<p>3.3. Esses dados são tratados para a segurança do sistema e a prevenção de fraude, com base no legítimo interesse da Atrupe, nos termos da Lei Geral de Proteção de Dados (Lei nº 13.709/2018).</p>

<h2>4. Propriedade intelectual</h2>
<p>4.1. O Atrupe, seu código, suas telas, textos, marcas e demais elementos pertencem à Atrupe e são protegidos pela Lei do Software (Lei nº 9.609/1998), pela Lei de Direitos Autorais (Lei nº 9.610/1998) e pela Lei da Propriedade Industrial (Lei nº 9.279/1996).</p>
<p>4.2. O teste não transfere nenhum direito sobre o sistema, além do uso descrito no item 1.</p>

<h2>5. Descumprimento</h2>
<p>5.1. O descumprimento destes Termos permite à Atrupe encerrar o teste e a conta, sem prejuízo da reparação das perdas e danos e das demais medidas legais cabíveis, inclusive por concorrência desleal.</p>

<h2>6. Registro do aceite</h2>
<p>6.1. O aceite destes Termos fica registrado com a data, a versão aceita, o endereço IP e o navegador usados no cadastro.</p>

<h2>7. Foro</h2>
<p>7.1. Fica eleito o foro da comarca da sede da Atrupe para resolver questões relativas a estes Termos.</p>
`.trim();

/** O hash do texto, guardado com o aceite: prova qual texto foi aceito. */
export const TRIAL_TERMS_SHA256 = createHash('sha256')
  .update(`${TRIAL_TERMS_VERSION}\n${TRIAL_TERMS_TITLE}\n${TRIAL_TERMS_HTML}`)
  .digest('hex');
