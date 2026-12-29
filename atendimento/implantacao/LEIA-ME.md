# Atendimento no WhatsApp: implantação

O suporte do Atrupe pelo WhatsApp roda sobre o Chatwoot 4.19.1 (imagem `-ce`), com o robô do kit
`whatsapp-support` 1.0.0 e a API do Atrupe (`src/core/atendimento`). O contexto do robô só o superadmin
edita, em **Super Admin › Atendimento › Robô**.

O Chatwoot, o robô e o OpenWA ficam numa **instância própria**, separada do servidor da API, para não
disputar memória com a produção. A API do Atrupe chama essa instância pelos endereços públicos.

| Peça | Onde |
|---|---|
| Instância | "Atendimento - Atrupe" (`i-0dc1b8fb4d310e6bc`), `52.6.18.128`, t4g.medium (ARM, 2 vCPU, 4 GB), Ubuntu 24.04, us-east-1, 30 GB |
| Painel da equipe | `https://atendimento.atrupe.com.br` |
| Robô | `https://atendimento.atrupe.com.br/robo/` (o Chatwoot avisa em `/robo/chatwoot`) |
| OpenWA (conexão não oficial) | `https://wa.atrupe.com.br/api/*` (só a API; o painel do OpenWA não fica público) |
| Rotas que o robô chama na API | `https://api.atrupe.com.br/atendimento/robo/*` (assinadas com `SUPPORT_BOT_SECRET`) |
| Arquivos | `compose.yml`, `Caddyfile`, `preparar-servidor.sh` e `implantar.sh`, nesta pasta |

## Acesso à instância

A porta 22 da instância só aceita o servidor da API (`18.214.154.178`). Entre passando por ele, com a chave
de deploy (`antigravity-deploy@atrupe`, acrescentada ao usuário `ubuntu` das duas máquinas):

```
ssh -i ~/.ssh/atrupe_deploy -o IdentitiesOnly=yes \
  -o ProxyCommand="ssh -i ~/.ssh/atrupe_deploy -W %h:%p ubuntu@18.214.154.178" ubuntu@52.6.18.128
```

Nos comandos abaixo, `<acesso>` é esse comando `ssh` inteiro, com o `ubuntu@52.6.18.128` no fim.

## Como fica no servidor

```
/home/ubuntu/atendimento/
  base/  gerado/  implantacao/  kit.json  escolhas.json   do git (a pasta atendimento/ do atrupe-back)
  segredos/  chatwoot.env  robo.env  openwa.env           fora do git (pasta 700, arquivos 600)
```

## Primeira implantação

1. **Arquivos.** Da raiz do `atrupe-back`, na máquina com os segredos:

   ```
   git archive HEAD atendimento/base atendimento/gerado atendimento/implantacao atendimento/kit.json \
     atendimento/escolhas.json | <acesso> 'mkdir -p ~/atendimento && tar -x --strip-components=1 -C ~/atendimento'
   tar -C atendimento -cf - segredos/chatwoot.env segredos/robo.env segredos/openwa.env \
     | <acesso> 'umask 077 && tar -x -C ~/atendimento && chmod 700 ~/atendimento/segredos'
   ```

   O `robo.env` precisa da `ANTHROPIC_API_KEY` (ou de outro provedor: veja `api.env.example`).
2. **Servidor**, uma vez só: `sudo bash ~/atendimento/implantacao/preparar-servidor.sh` (swap de 2 GB,
   Docker e teto para os logs). Depois, abra outra sessão de SSH para o grupo `docker` valer.
3. **Atendimento:** `bash ~/atendimento/implantacao/implantar.sh`. Ele baixa as imagens, constrói o robô,
   prepara o banco do Chatwoot, sobe tudo, espera os três endereços públicos responderem e aplica a marca
   e o tema do Atrupe. O Caddy emite os certificados na primeira subida.
4. **Super administrador do Chatwoot.** A página que o cria fica fechada no Caddy para todos, porque
   robôs de varredura visitam o domínio minutos depois do certificado. Para criar, abra só para o IP de
   quem vai criar a conta (o de `https://checkip.amazonaws.com`, na máquina dessa pessoa):

   ```
   cd ~/atendimento/implantacao && ATENDIMENTO_ONBOARDING_IP=<ip>/32 docker compose up -d caddy
   ```

   Abra `https://atendimento.atrupe.com.br/installation/onboarding`, crie o super administrador e guarde a
   senha no cofre: ninguém da equipe usa essa conta no dia a dia. Depois feche a página de novo:
   `docker compose up -d caddy`.
5. **Platform App.** Em `https://atendimento.atrupe.com.br/super_admin`, **Platform Apps › Novo**, nome
   "Atrupe". O token vira `CHATWOOT_PLATFORM_TOKEN` no `segredos/api.env`.
6. **API.** Acrescente as linhas de `segredos/api.env` ao `/home/ubuntu/atrupe-back/.env.prod` do servidor
   da API e refaça o job `deploy-prod` da última execução do `main` no GitHub Actions: o
   `scripts/prepare-stack.py` só lê o `.env.prod` no deploy. Sem essas variáveis, a API sobe normal, as
   rotinas não rodam e as telas dizem que o atendimento não está configurado.
7. **Número.** No Atrupe, **Super Admin › Atendimento › WhatsApp**, conecte o número por uma das duas formas:
   - **Pelo WhatsApp Web (não oficial)**: a tela mostra o aviso de risco e, depois do aceite, o QR. No
     celular do número: WhatsApp › Aparelhos conectados › Conectar um aparelho. O celular precisa ficar
     ligado e com internet.
   - **API oficial**: Phone number ID, WABA ID e token permanente da Meta. A tela devolve a URL de retorno
     e o token de verificação para cadastrar no app da Meta, assinando o campo `messages`.
   - **Os dois ao mesmo tempo:** com um número ligado, "Conectar outro número" na outra forma de conexão
     acrescenta um canal, e o primeiro continua de pé. A tela mostra um bloco por canal, a conferência de
     15 minutos olha os dois e o robô atende os dois. Na mesma forma de conexão, o número novo toma o lugar
     do anterior. "Deixar de usar este número" tira um dos dois da tela e da conferência; as conversas
     dele ficam no painel. O único número não sai.
   - **Número que os clientes chamam:** o botão flutuante do WhatsApp nas telas do sistema, o "Suporte"
     do "?" do topo e as páginas de conta suspensa e de senha usam o número escolhido no bloco "Número
     que os clientes chamam" da mesma tela. Com um número só, vale ele. Com dois e sem escolha, vale o
     da API oficial. O número do WhatsApp Web vem da conferência de 15 minutos. A API expõe esse número
     em `GET /atendimento/contato`, sem sessão (é a linha do suporte). Sem número, as telas escondem o
     contato.
8. **Robô.** Em **Super Admin › Atendimento › Robô**, confira o contexto (vem da base de suporte do Start de
   29/10/2026) e o modo. O robô começa **sugerindo** respostas à equipe; passe para "responde sozinho"
   quando estiver bom.
9. **Painel.** **Abrir painel** leva o superadmin ao Chatwoot já logado. A equipe do painel são os
   superadmins ativos; quem deixa de ser sai do painel na conferência diária (04:20).
10. **Celular.** Em **Super Admin › Atendimento**, no bloco "Atendimento no celular", cada pessoa cria a
    senha dela para o app **Chatwoot** (Play Store e App Store). No app: o endereço da instalação
    (`https://atendimento.atrupe.com.br`), o e-mail dela e essa senha; a opção "Login via SSO" do app não
    serve (é da edição paga). Ao criar a senha, o Atrupe liga os avisos no celular dela: a conversa que o
    robô passou para a equipe, a conversa atribuída, a mensagem nova nas conversas dela e a menção. A
    conversa que ainda está com o robô fica pendente e não avisa. O aviso sai do Chatwoot para o app pelo
    servidor de avisos do fornecedor (`hub.2.chatwoot.com`, por https): o servidor do atendimento precisa
    alcançá-lo, e `ENABLE_PUSH_RELAY_SERVER` não pode estar `false` no `chatwoot.env` (sem a linha, vale
    ligado; `DISABLE_TELEMETRY` não desliga os avisos).

## Atualizar (kit, tema ou estes arquivos)

Repita o envio dos arquivos do passo 1 (os segredos só quando mudarem) e rode o `implantar.sh` de novo. Ele
migra o banco do Chatwoot, recria só o que mudou e reaplica a marca e o tema.

### Mudanças nossas no robô do kit

O `kit.json` guarda a impressão (sha256) de cada arquivo do kit como ele veio. Os arquivos abaixo foram
mudados aqui de propósito; ao atualizar o kit, refaça estas mudanças sobre a versão nova. Os testes de
`atendimento/testes/` dizem se cada uma continua valendo: `node --test atendimento/testes/*.test.mjs`,
da raiz do `atrupe-back`.

- **03/12/2026, `bot/src/bot.mjs` e `bot/src/prompt.mjs`: o robô não fica mudo esperando a equipe.**
  - **O que mudou:**
    - Depois que o robô passa a conversa, se ninguém da equipe respondeu ainda, ele segue respondendo as
      perguntas novas. A pessoa pedir a equipe de novo recebe "a equipe já foi avisada".
    - A primeira resposta da equipe encerra isso.
    - Teto: o dobro do limite de respostas.
  - **Antes:** a conversa aberta ficava sem resposta até alguém da equipe aparecer, inclusive fora do
    horário.
  - **Passagem:** o robô passa na hora quando a pessoa pede, em reclamação séria, cobrança contestada ou
    risco. Nos outros casos, oferece antes ("continuar comigo ou falar com alguém da equipe?").
  - **Lacunas:** a resposta que oferece a equipe por não saber também entra nas lacunas (categoria
    `nao_sei`).
  - **Para valer no ar:** mande os arquivos e rode o `implantar.sh` (seção acima). O robô é reconstruído.
- **07/12/2026, `bot/src/bot.mjs`: o robô não falha mais quando a pessoa manda duas mensagens seguidas.**
  - **Antes:** a mensagem que chegava enquanto o robô respondia a anterior entrava na memória antes da
    resposta. Na leva seguinte, a conversa mandada à IA terminava na fala do robô, a IA recusava (http400)
    e a conversa ia para a equipe com "Tive um problema para responder agora" (conversas 18 e 19).
  - **O que mudou:** a função `endWithPerson` faz a conversa sempre terminar na fala da pessoa, com o que
    a leva trouxe.
  - **Teste:** `atendimento/testes/robo-fim-na-pessoa.test.mjs`.
  - **O kit ainda tem o defeito** (versão instalada em 08/12/2026): levar a correção ao kit.
- **14/12/2026, `bot/src/bot.mjs`, `bot/src/prompt.mjs`, `bot/src/server.mjs` e `server/provision.mjs`: o robô não
  sai da conversa.** Decisão do Maicol: a passagem para a equipe não estava clara para quem atende, e a pessoa
  ficava sem resposta depois que alguém da equipe respondia uma vez e saía.
  - **A fila da equipe:** a etiqueta nova `aguardando-equipe` (vermelha, no menu do painel) marca a conversa em
    que a pessoa espera alguém da equipe. O robô a põe quando chama a equipe ou quando volta a responder, e a
    tira na primeira resposta de uma pessoa. Clicar nela no menu mostra só quem precisa de uma pessoa agora. A
    `robo-passou` continua, como histórico de que o robô chamou a equipe.
  - **A volta do robô:** a conversa está com a equipe, a pessoa escreve e ninguém da equipe responde em 10
    minutos: o robô volta a responder, diz que a equipe ainda não conseguiu responder, deixa uma nota interna
    ("O robô voltou a responder nesta conversa...") e põe a conversa na fila. Fora do horário de atendimento,
    volta na hora, a não ser que alguém da equipe tenha escrito nos últimos 10 minutos. Vale também para a
    conversa que a equipe abriu sem o robô. A resposta de uma pessoa da equipe faz o robô parar de novo.
  - **O prazo:** `RESUME_AFTER_MINUTES` no `robo.env` (padrão 10; 0 desliga a volta). O relógio fica na memória
    do robô: se o robô reiniciar, a contagem recomeça na mensagem seguinte da pessoa.
  - **Sem teto na espera:** saiu o limite do dobro das respostas enquanto a equipe não responde. O robô segue
    até uma pessoa responder.
  - **O aviso à pessoa na passagem:** o robô diz que avisou a equipe e que segue na conversa, em vez de dizer
    que transferiu. Se as mensagens fixas de passagem do Super Admin › Atendimento disserem "vou transferir",
    troque por algo como "Avisei a equipe, que responde por aqui. Enquanto isso, sigo com você."
  - **Para valer no ar:** mande os arquivos e rode o `implantar.sh`. A etiqueta nova é criada na conta na
    próxima vez que a conta for conferida (o provisionamento cria as que faltam); enquanto ela não existir na
    conta, o painel não a mostra.
  - **Testes:** `atendimento/testes/robo-volta.test.mjs` e o `robo-espera.test.mjs`.
- **15/12/2026, `bot/src/bot.mjs` e `shared/report.mjs`: a volta do robô avisa a equipe no WhatsApp.**
  - **O que mudou:** quando o robô volta à conversa, ele manda à rota `events` uma passagem da categoria nova
    `volta` ("a equipe não respondeu e o robô voltou", em `GAP_CATEGORIES`), com o motivo e o que a pessoa
    escreveu. A API manda o aviso aos números de Super Admin › Atendimento › WhatsApp, como numa passagem, e o
    lembrete de 30 minutos vale a partir dela. O aviso da volta sai mesmo que a conversa tenha sido avisada há
    menos de 30 minutos, porque o robô só volta depois de uma resposta da equipe.
  - **Precisa** do relatório ligado na tela do robô ("Registrar o que o robô passou para a equipe"), como o
    aviso da passagem.
  - **Testes:** dois em `robo-volta.test.mjs`; na API, `atendimento.service.spec.ts` e
    `atendimento-avisos.spec.ts`.
- **15/12/2026, `bot/src/bot.mjs`: resposta automática do outro lado e conversa com outra automação.** Sem o
  teto de respostas na espera, a mensagem de ausência do WhatsApp Business da pessoa faria o robô conversar sem
  fim (na conversa 28, em 14/12, chegou "Agradecemos sua mensagem. Não estamos disponíveis no momento...").
  - **Resposta automática:** a mensagem que chega até 30 segundos depois de uma fala nossa (do robô ou da
    equipe) com frase de ausência ("mensagem automática", "não estamos disponíveis", "agradecemos sua
    mensagem", "retornaremos em breve", "fora do horário"...) ou com o mesmo texto que a pessoa já mandou não
    recebe resposta, não conta o prazo da volta e não entra na memória do robô. No registro do robô:
    `skipped` com `auto_reply`.
  - **Freio:** 6 respostas seguidas da pessoa, cada uma até 8 segundos depois da nossa fala, param o robô
    naquela conversa. Nada vai à pessoa; a equipe recebe a nota "O robô parou de responder nesta conversa...",
    a conversa entra na fila `aguardando-equipe` e vai à rota `events` como `limite` (aviso no WhatsApp). A
    resposta de alguém da equipe solta o robô. Não é teto de respostas: quem escreve no ritmo de uma pessoa
    não chega lá.
  - **Os números** ficam em `AUTO_REPLY_WINDOW_MS`, `FAST_REPLY_MS` e `FAST_RUN_LIMIT`, no começo do `bot.mjs`.
  - **Testes:** `atendimento/testes/robo-automatica.test.mjs`. O `robo-volta.test.mjs` desliga o freio, porque
    ali as mensagens chegam na velocidade de uma máquina.

## Backup

A AWS Backup copia o disco da instância todo dia às 02:00 (horário de Brasília) e guarda 7 dias. O disco
tem o banco do Chatwoot, os anexos das conversas e as sessões do OpenWA (volumes do Docker). Restaurar é
restaurar o volume pela AWS, com a empresa que cuida da infraestrutura.

## Homolog

Uma API por vez: a conta do Chatwoot é criada pela API que a usa. Para testar com a API do homolog, ponha as
variáveis no `.env.dev` e o `PROJECT_URL` do robô em `https://dev.atrupe.com.br/atendimento/robo`. Ao voltar
para a produção, **tire as variáveis do `.env.dev`** e conecte o número de novo pela tela de produção. Sem
tirar, a rotina do homolog segue conferindo o número antigo e mandando aos superadmins, uma vez por dia, um
e-mail de que ele parou (com `[Homolog]` no assunto).

## Quando o número para

Por dentro, um número que caiu não mostra erro: o painel só fica vazio, como num dia sem conversas. Por isso
a API confere o número atual a cada 15 minutos (a sessão no OpenWA, ou a saúde na Meta pelo Chatwoot):

- **Quem é avisado:** os superadmins ativos, por e-mail (o SMTP `MAIL_*` que a API já usa; sem ele, o aviso
  não sai e o erro fica no log da API). O e-mail diz o que se viu, o que fazer e, quando é o caso, que a
  correção é de quem cuida do servidor.
- **Quando:** quando o número para, pede atenção ou volta, e uma vez por dia enquanto estiver parado. O que
  costuma passar sozinho (o OpenWA tentando de novo, a sessão iniciando) só vira aviso se continuar na
  conferência seguinte. Se nenhum e-mail sair, o aviso é tentado de novo na conferência seguinte.
- **Como voltar:** em **Super Admin › Atendimento › WhatsApp**, que mostra o que a conferência viu. "Ler o QR
  de novo" (WhatsApp Web) ou "Trocar o token da Meta" (API oficial) retomam a mesma caixa, e as conversas
  continuam nela. "Conectar outro número" cria uma caixa nova.
- **Instância fora do ar:** `cd ~/atendimento/implantacao && docker compose ps` e `docker compose logs
  --tail 100 <serviço>`; `bash implantar.sh` sobe de novo o que tiver caído.
- **"Uma mensagem do WhatsApp não chegou ao painel depois de todas as tentativas"
  (`adaptador_mensagens_perdidas`, atenção):** o adaptador desistiu de uma mensagem depois de 5 tentativas,
  30 segundos entre elas. O e-mail traz o último erro, como um 401 do Chatwoot. Essa mensagem se perdeu e
  não volta pelo reenvio. O aviso sai de novo se a contagem crescer. O OpenWA só zera a contagem quando o
  plugin é religado. Com `adaptador_com_erro` (fora), a fila encheu ou a mensagem se perdeu antes dela.
  Nos dois casos, corrija a causa, mande uma mensagem de teste e religue o plugin na instância (a chave
  fica dentro do contêiner):

  ```
  cd ~/atendimento/implantacao
  docker compose exec -T openwa sh -c 'for a in disable enable; do curl -s -X POST -H "X-API-Key: $API_MASTER_KEY" http://127.0.0.1:2785/api/plugins/chatwoot-adapter/$a; echo; done; curl -s -H "X-API-Key: $API_MASTER_KEY" http://127.0.0.1:2785/api/plugins/chatwoot-adapter/health; echo'
  ```

  A última linha deve mostrar `"healthy":true`. A fila de reenvio fica guardada à parte e não se perde.

A conferência não vê uma mensagem que se perde no caminho antes de chegar ao adaptador: depois de implantar
e de cada atualização, mande uma mensagem de outro celular e veja a resposta chegar.

## Bateria de conversas

Antes de abrir o Léo para os clientes, e depois de cada mudança grande nas instruções ou nos perfis, rode a
bateria. Ela usa a IA de verdade e a configuração de produção, e não envia nada a ninguém. Os casos ficam em
`atendimento/bateria.json`, um ou mais por perfil e um para cada coisa que nunca pode acontecer. O formato está em
`references/bateria.md` do kit.

Da raiz do `atrupe-back` (máquina com o kit), com o `robo.env` desta máquina copiado para
`atendimento/segredos/`, que o git ignora:

```
node <kit>/scripts/kit.mjs bateria atendimento --casos atendimento/bateria.json --env atendimento/segredos/robo.env --account 2
```

O relatório sai em `atendimento/conferencia/bateria-<data-hora>/relatorio.md`, para a Nathiely e o Maicol
aprovarem. Cada caso custa o mesmo que uma conversa no atendimento.

## Conferir

Com o atendimento no ar, da raiz do `atrupe-back` (máquina com o kit instalado):

```
node <kit>/scripts/kit.mjs verify atendimento --env <arquivo .env com as variáveis da API> --account <id da conta>
node <kit>/scripts/kit.mjs look atendimento --account <id da conta> --user <id da pessoa de teste> --env <arquivo .env>
```

O `verify` traz uma linha `numero_conectado_<sessão>` para cada sessão do OpenWA. O número da rota oficial
aparece na tela WhatsApp e na rotina de 15 minutos.

## Conexão não oficial (OpenWA): riscos

O OpenWA 0.29.1 conecta o número como um aparelho do WhatsApp Web, com o plugin `chatwoot-adapter`
(0.9.15), que a API instala pelo catálogo na primeira conexão. O WhatsApp não aprova esse uso:

- o número pode ser banido, com mais chance em volume alto ou em mensagens para quem não salvou o contato;
- o celular do número precisa ficar ligado e com internet; aparelhos conectados saem depois de um tempo
  sem uso do celular (fala-se em 14 dias);
- o OpenWA nunca terá a API oficial. Para trocar depois, conecte pela API oficial na mesma tela.

Prefira um número dedicado ao suporte, que a empresa aceite perder. Grupos ficam fora do atendimento.
