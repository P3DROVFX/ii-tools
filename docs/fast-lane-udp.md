# Fast Lane por UDP (`IIU1`)

Com *Mais rápida* ligada, o celular envia arquivos a partir de 1 MiB ao PC em datagramas
UDP quando o PC anuncia `fileLaneUdp`. O TCP trata cada pacote perdido como rede cheia e
reduz a velocidade. Aqui o ritmo segue o que o PC confirma que recebeu, e só o que faltou
é enviado de novo.

Código: [`UdpLane.kt`](../app/src/main/kotlin/dev/ii/tools/link/UdpLane.kt) envia e
[`lane_udp.rs`](../windows/src/lane_udp.rs) recebe.

## 1. Compatibilidade

| Celular | PC | Transferência |
| --- | --- | --- |
| novo | anuncia `fileLaneUdp` | `IIU1` |
| novo | só `fileLane` | `IIL1`, como antes |
| antigo | qualquer | `IIL1`, como antes |

O cabeçalho `file`, a oferta `lane`, o token e o `ok`/`err` pelo WebSocket não mudam. A lane
por USB (`adb reverse`) continua em `IIL1`, porque o `adb` só leva TCP. Do PC para o celular
nada muda: continua em `IIL1`.

O helper do shell Linux ainda não anuncia `fileLaneUdp`, então recebe por `IIL1` até ganhar o
mesmo receptor. `lane_udp.rs` usa só `ring`, `socket2` e `tokio`, que o helper já tem.

## 2. A lane

A conexão TCP na porta do link começa com `IIU1` em claro, no lugar de `IIL1`. Depois vem
TLS com o certificado fixado e o token de 32 bytes. Em seguida:

1. **Celular → PC:** `u16` com a porta UDP do celular.
2. **PC → celular:** `u16` com a porta UDP do PC, 16 bytes da chave dos dados e 16 bytes da
   chave das respostas. Porta 0 quer dizer que o PC não tem UDP: vale o passo 4 desde o byte 0.
3. O arquivo segue por UDP. A lane fica aberta.
4. **Só se o UDP parar, celular → PC:** `u64` com a posição de onde continua e o resto do
   arquivo, em ordem, na própria lane. A posição nunca passa do que o PC já tem em ordem. O
   PC descarta o que receber repetido.
5. **PC → celular:** um byte, `0` com o arquivo salvo ou `1` em caso de falha.

O celular desiste do UDP se nenhum datagrama for respondido em 700 ms, ou se nada for
confirmado por 2 s. No primeiro caso, os próximos arquivos para esse PC vão direto por
`IIL1` durante 10 minutos.

O PC abre uma porta própria para cada arquivo e manda respostas vazias ao celular até ouvi-lo.
Isso abre o firewall do PC para a volta, sem regra nova.

## 3. Datagramas

Números em big-endian. Cada datagrama é `[u8 0xA8][u8 tipo][u64 número]` e o conteúdo selado
com AES-128-GCM. Os 10 bytes iniciais são os dados associados. O nonce são 4 bytes zero e o
número, que nunca se repete com a mesma chave. Um reenvio usa um número novo.

| Tipo | Sentido | Conteúdo |
| --- | --- | --- |
| 1 dados | celular → PC | `[u32 bloco][u16 tamanho do bloco]` e os bytes. O bloco `n` começa em `n × tamanho`. |
| 2 sonda | celular → PC | Zeros até completar o tamanho testado. |
| 3 resposta | PC → celular | Veja abaixo. |

A sonda descobre o maior datagrama que chega: 1472 bytes (1452 em IPv6, ou o MTU de uma VPN)
e, se ele não passar, 1200.

A resposta sai a cada 2 ms enquanto chegam dados e a cada 50 ms sem novidade:

| Campo | Significado |
| --- | --- |
| `u16` | Maior sonda recebida. |
| `u32` | Blocos recebidos em ordem desde o início. |
| `u32` | Primeiro bloco para o qual ainda não há espaço. 0 antes do primeiro bloco. |
| `u32` | Microssegundos desde o último datagrama recebido. |
| `u64` | Um depois do maior número recebido. |
| `u64` | Base: todos os números antes dela chegaram, ou são mais antigos que os últimos 8192. |
| bits | Um por número a partir da base, do bit mais alto para o mais baixo. |

Uma resposta perdida não faz falta, porque a seguinte repete o que ela dizia.

## 4. Ritmo

O controle segue as ideias do BBR: a velocidade é a maior taxa que o PC confirmou nas últimas
rodadas, com uma tentativa de 25% a mais a cada oito. Se o tempo de ida e volta subir mais
de 3 ms, o celular reduz 10% para esvaziar a fila. Perdas sozinhas não reduzem o ritmo.

## 5. Medições

Celular e PC em namespaces de rede separados, com o `FileLane.kt` do app rodando na JVM e o
host deste repositório compilado para Linux. Entre eles, um enlace simulado de 600 Mbit/s com
cerca de 4,6 ms de ida e volta e fila de 40 ms. O TCP usa CUBIC. Mediana de três envios, com o
SHA-256 conferido em todos:

| Perda de pacotes | `IIL1` (TCP) | `IIU1` (UDP) |
| --- | --- | --- |
| 0% | 67,8 MB/s | 67,5 MB/s |
| 0,1% | 12,8 MB/s | 67,6 MB/s |
| 0,5% | 4,9 MB/s | 65,7 MB/s |
| 1% | 3,4 MB/s | 65,3 MB/s |

Os dois primeiros casos usam 100 MB e os outros, 60 MB. Sem perda os dois empatam. Em um
enlace sem limite de velocidade o TCP ganha com folga, porque o kernel agrupa os pacotes: o
UDP chega a cerca de 300 MB/s nessa máquina. Com BBR no lugar do CUBIC, o TCP também mantém a
velocidade com perda, mas o app não escolhe o algoritmo do sistema.

Falta medir em um celular real no Wi-Fi, onde o rádio já reenvia parte do que se perde.
