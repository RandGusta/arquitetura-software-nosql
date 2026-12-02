# Microserviços com Node.js

Projeto didático com Produtos, Pedidos e Entregas, acessados por um API Gateway.
Produtos utiliza PostgreSQL. Pedidos e Entregas utilizam MongoDB em bancos separados.

A integração se baseia em [BrayanBRZ/arquitetura-software](https://github.com/BrayanBRZ/arquitetura-software/tree/main/microservicos)
(commit `c443052`). Foram incorporados rastreio, unicidade por pedido, consulta da
entrega pelo pedido e atualização por `PUT`. A migração local de Pedidos para MongoDB
foi preservada: os pedidos usam ObjectId. Entregas utiliza a porta `3003` dentro
do container e publica a porta `3004` no computador, evitando conflito com Clientes
de outras atividades na porta `3003`.
O serviço de Clientes da referência não faz parte desta integração.

## Arquitetura

```mermaid
flowchart TB
    Cliente["Cliente REST"] --> Gateway["API Gateway :3000"]
    Gateway -->|/produtos| Produtos["Produtos :3001"]
    Gateway -->|/pedidos| Pedidos["Pedidos :3002"]
    Gateway -->|/entregas| Entregas["Entregas :3003"]
    Pedidos -->|HTTP| Produtos
    Entregas -->|"GET /pedidos/:id"| Pedidos
    Produtos --> ProdutosDB[("PostgreSQL: produtos_db")]
    Pedidos --> PedidosDB[("MongoDB: pedidos_db")]
    Entregas --> EntregasDB[("MongoDB: entregas_db")]
```

## Estrutura

```text
microservicos/
├── gateway/
├── produtos/
├── pedidos/
├── entregas/
│   ├── db.js
│   ├── server.js
│   ├── package.json
│   ├── package-lock.json
│   ├── Dockerfile
│   ├── .dockerignore
│   ├── requests.http
│   └── test/entregas.test.js
├── banco/init.sql
├── .env.example
├── docker-compose.yml
└── README.md
```

## Executar com Docker Compose

Com o Docker Desktop iniciado, entre no diretório `microservicos`:

```bash
cd microservicos
docker compose up --build
```

O Compose inicia PostgreSQL, MongoDB, os três serviços e o Gateway. Os bancos
possuem volumes para persistência. Pedidos e Entregas aguardam o healthcheck do MongoDB;
Entregas começa a aceitar requisições após conectar ao seu banco.
Antes de iniciar a API, Entregas também aguarda a criação do índice único de `pedido_id`.
Documentos anteriores sem `codigo_rastreio` recebem um UUID persistido nessa inicialização;
códigos existentes são preservados.
Se um banco existente contiver entregas duplicadas para o mesmo pedido, a inicialização
falhará; revise esses documentos antes de criar o índice. Nenhum registro é apagado automaticamente.

As configurações padrão funcionam sem `.env`. Para personalizar, copie
`.env.example` para `.env` dentro de `microservicos`. Se já existir um `.env`,
preserve-o e acrescente apenas as variáveis necessárias.

| Variável do Compose | Uso | Padrão |
| --- | --- | --- |
| `MONGO_URL` | MongoDB de Pedidos (aceita a URI externa já utilizada) | `mongodb://mongo:27017/pedidos_db` |
| `ENTREGAS_DATABASE_URL` | MongoDB de Entregas | `mongodb://mongo:27017/entregas_db` |
| `ENTREGAS_PORT` | Porta de Entregas no computador | `3004` |

O container de Entregas recebe `DATABASE_URL`, `PEDIDOS_URL` e `PORT`.
O Gateway recebe `ENTREGAS_URL=http://entregas:3003`, além das URLs dos serviços existentes.
O MongoDB interno fica acessível na rede do Compose, sem porta publicada no host.

Para encerrar preservando os dados:

```bash
docker compose down
```

`docker compose down -v` também apaga os dados dos volumes locais.

## Endereços

| Serviço | Endereço |
| --- | --- |
| API Gateway | `http://localhost:3000` |
| Produtos | `http://localhost:3001` |
| Pedidos | `http://localhost:3002` |
| Entregas | `http://localhost:3004` |
| PostgreSQL | `localhost:5433` |

O acesso principal é pelo Gateway na porta `3000`.

### Conflito de porta ou falha de resolução de `mongo`

Se outra atividade mantém Clientes na porta `3003`, Entregas pode continuar
publicado em `3004`; o Gateway usa o endereço interno `http://entregas:3003`.
Após mudar o Compose, recrie os containers com `docker compose up -d --build --force-recreate`.
Execute os comandos na pasta deste projeto ou informe o caminho completo com `-f`.

O erro `getaddrinfo EAI_AGAIN mongo` significa que Entregas não conseguiu resolver
o nome do MongoDB. Inicie MongoDB e Entregas pelo mesmo Compose, para compartilhar
a rede padrão e o nome de serviço `mongo`. Após uma falha de criação de rede/porta,
recrie os containers pelo Compose. Confira o resultado com
`docker compose logs --tail=50 mongo entregas gateway`.
O aviso `strictQuery` do Mongoose 6 é um aviso de depreciação e não impede a conexão.

## Fluxo de requisições

### Apresentação prática sem mostrar o código

Abra `microservicos/demonstracao.http` no VS Code com a extensão
[REST Client, de Huachao Mao](https://marketplace.visualstudio.com/items?itemName=humao.rest-client).
Com os containers iniciados, clique em **Send Request** acima de cada requisição,
seguindo as etapas numeradas. O arquivo captura automaticamente os IDs retornados
nas etapas de criação; execute essas etapas antes das consultas dependentes.
As requisições cadastram dados reais de demonstração nos bancos em execução.

A apresentação mostra o produto sendo criado no PostgreSQL, o pedido e a entrega
no MongoDB, a consulta pelo Gateway e a atualização do status. O retorno `409` ao
repetir uma entrega e o `400` ao informar status inválido demonstram as validações.
Pedidos recebe `produtoId` e `quantidade`; `clienteId` não integra o contrato atual.
O `_id` de Pedidos é um ObjectId textual, por isso a consulta não usa `/pedidos/1`.

Para comprovar que os documentos estão no MongoDB, no terminal **CMD**:

```bat
set "COMPOSE_NOSQL=C:\Users\gusta\OneDrive\Área de Trabalho\Faculdade\2026\ARQ\NoSQL\arquitetura-software\microservicos\docker-compose.yml"
docker compose -f "%COMPOSE_NOSQL%" exec mongo mongosh pedidos_db --quiet --eval "db.pedidos.find().toArray()"
docker compose -f "%COMPOSE_NOSQL%" exec mongo mongosh entregas_db --quiet --eval "db.entregas.find().toArray()"
```

Compare os `_id` dos documentos com os retornados pelas APIs. Para demonstrar
persistência, mantenha o arquivo `.http` aberto e execute:

```bat
docker compose -f "%COMPOSE_NOSQL%" stop
docker compose -f "%COMPOSE_NOSQL%" up -d
```

Aguarde os serviços e repita apenas as etapas **5 e 11** do arquivo, sem criar novos
registros. Os mesmos IDs, o rastreio e o status atualizado devem permanecer.
Os dados são preservados pelos volumes; não utilize `down -v` nessa demonstração.

Execute as requisições abaixo em sequência. O arquivo `entregas/requests.http`
também contém os exemplos de Entregas pelo Gateway.

### Criar um produto

```http
POST http://localhost:3000/produtos
Content-Type: application/json

{ "nome": "Teclado", "preco": 150 }
```

### Criar um pedido

Use o `id` numérico retornado por Produtos:

```http
POST http://localhost:3000/pedidos
Content-Type: application/json

{ "produtoId": 1, "quantidade": 2 }
```

Pedidos retorna `_id` do MongoDB. Use esse valor nas requisições seguintes.
`produtoId` e `quantidade` devem ser números inteiros positivos. O pedido armazena
um snapshot do nome e preço do produto, total com duas casas decimais e timestamps.
Produto inexistente retorna `400`; falhas ou respostas inválidas de Produtos retornam
`503`, sem gravar pedido. Falhas ao persistir o pedido retornam `500`.

```http
GET http://localhost:3000/pedidos

GET http://localhost:3000/pedidos/ID_DO_PEDIDO
```

### Cadastrar entrega

```http
POST http://localhost:3000/entregas
Content-Type: application/json

{
  "pedidoId": "ID_DO_PEDIDO",
  "endereco": "Rua das Flores, 123, Centro"
}
```

`pedidoId` deve ser um ObjectId de 24 caracteres hexadecimais e `endereco` deve
ser um texto não vazio. Antes de gravar, Entregas consulta `GET /pedidos/:id`
via HTTP com timeout de 3 segundos. Pedido inexistente retorna `400`;
falha ou indisponibilidade de Pedidos retorna `503`, sem cadastrar a entrega.

O cadastro retorna `201` com `_id`, `pedido_id`, `endereco`, `status`, `createdAt`
e `updatedAt`, além de `codigo_rastreio` UUID gerado pelo servidor. O status inicial
é sempre `PREPARANDO`; status e rastreio enviados pelo cliente não substituem os valores do servidor.
Não existe chave estrangeira nem acesso direto ao banco de Pedidos.
Também é aceito `pedido_id` no lugar de `pedidoId`, sempre como ObjectId textual.
Uma segunda entrega para o mesmo pedido retorna `409`, inclusive em requisições simultâneas.

### Listar e consultar entregas

```http
GET http://localhost:3000/entregas

GET http://localhost:3000/entregas/ID_DA_ENTREGA

GET http://localhost:3000/entregas/pedido/ID_DO_PEDIDO
```

### Atualizar status

```http
PATCH http://localhost:3000/entregas/ID_DA_ENTREGA/status
Content-Type: application/json

{ "status": "ENVIADO" }
```

Estados permitidos: `PREPARANDO`, `ENVIADO`, `EM_TRANSITO`, `ENTREGUE` e `CANCELADO`.
A atualização retorna `200` com o documento atualizado e modifica apenas o status
e `updatedAt`. São permitidas alterações entre quaisquer desses estados, sem
regras adicionais de transição. IDs e status inválidos retornam `400`;
entrega inexistente retorna `404`; falhas de persistência retornam `500`.
`PUT /entregas/:id/status` também é aceito, conforme a referência.
O pedido, endereço e código de rastreio são preservados em ambos os métodos.

## Executar Entregas localmente

Requer Node.js 20 ou superior, MongoDB acessível e Pedidos em execução.
Em PowerShell, no diretório `microservicos/entregas`:

```powershell
npm ci
$env:DATABASE_URL = "mongodb://localhost:27017/entregas_db"
$env:PEDIDOS_URL = "http://localhost:3002"
$env:PORT = "3003"
npm start
```

Essas variáveis devem ser definidas no ambiente; a execução local não carrega `.env`
automaticamente. A URI acima pressupõe um MongoDB local separado do Compose.

## Testes

Para instalar as dependências e executar a suíte completa, na pasta `microservicos`:

```bash
npm ci
npm --prefix gateway ci
npm --prefix pedidos ci
npm --prefix entregas ci
npm test
```

Os testes de contrato de Pedidos e Entregas verificam validações e falhas HTTP e de
persistência. A suíte de integração usa `mongodb-memory-server` com um processo MongoDB
real temporário (8.2.6), bancos separados, os serviços de Pedidos e Entregas e o Gateway.
Verifica persistência após reconexão, índice único sob concorrência, rastreio,
timestamps e ausência de documentos órfãos. Produtos é substituído por uma API HTTP
de teste; PostgreSQL e Docker não são exercitados por essa suíte.

O primeiro `npm ci` pode baixar o binário do MongoDB para o cache de testes e requer
internet. Nenhum teste utiliza o `.env` ou os bancos existentes. Requer Node.js 20.19
ou superior. Para executar apenas os testes sem MongoDB, use `npm --prefix pedidos test`
e `npm --prefix entregas test` após instalar as respectivas dependências e as do Gateway.

Para conferir os documentos e o índice no ambiente Docker:

```bash
docker compose exec mongo mongosh pedidos_db --quiet --eval 'db.pedidos.find().toArray()'
docker compose exec mongo mongosh entregas_db --quiet --eval 'db.entregas.find().toArray()'
docker compose exec mongo mongosh entregas_db --quiet --eval 'db.entregas.getIndexes()'
```

Para validar a persistência entre reinícios dos containers, anote os IDs criados,
execute `docker compose stop` e `docker compose up -d`, aguarde os serviços e consulte
os mesmos IDs pelo Gateway. Preserve os volumes.
