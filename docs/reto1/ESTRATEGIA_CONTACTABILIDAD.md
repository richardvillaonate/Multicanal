# Cómo lograr que más prospectos contesten la llamada

**Propuesta para el Reto 1 · Prueba técnica Fullstack Developer**
Presentada a Ecomfy · Noviembre de 2026

---

## Cómo leer este documento

Este documento es el resultado de mi investigación sobre el problema de contactabilidad y mi propuesta para resolverlo. Partí de dos fuentes: lo que Ecomfy publica en sus sitios (Ecomfy App y Ecomfy Lead) y mi estudio de cómo funcionan las llamadas de ventas en Estados Unidos: reputación de números, firma de llamadas, permisos y regulación.

Hay algo que quiero dejar claro desde el inicio: **no tuve acceso a datos internos de Ecomfy**. Por eso, lo que escribo como diagnóstico son **hipótesis con una forma concreta de comprobarlas**, no conclusiones. Cuando asumo algo, lo digo, y al final (sección 12) detallo qué datos les pediría para confirmar o descartar cada hipótesis.

---

## La idea en pocas palabras

Cuando un agente no logra hablar con un prospecto, la reacción más común es llamar más veces, desde más números o por más canales. Mi investigación me lleva a una conclusión distinta: eso casi nunca funciona. Si el teléfono del prospecto está mal, o el número del agente ya está marcado como spam, cada llamada extra solo cuesta más dinero, genera más quejas y empeora la reputación.

Lo que propongo es **cerrar el circuito**. Es decir, asegurar que cada lead:

1. **Entre por una sola puerta**, con prueba de que dio permiso para ser contactado.
2. **Se revise una vez**: que el teléfono sirva, que no esté en listas de "no llamar" y que el permiso sea válido.
3. **Tenga un solo dueño** y un tiempo máximo para el primer intento.
4. **Se contacte solo por los canales que permitió**, en el horario correcto.
5. **Deje de recibir mensajes en cuanto responda**, compre o pida que lo dejen en paz.
6. **Deje un resultado registrado**, para que el siguiente lead se trabaje mejor.

### Qué puede hacer Ecomfy y qué no

Parte del problema ocurre fuera de la plataforma. Por eso separo las responsabilidades así:

| | Qué incluye | Qué propongo hacer al respecto |
|---|---|---|
| **Lo controla Ecomfy** | Que el lead llegue bueno (teléfono válido, permiso claro), la rapidez de entrega, las alertas al agente, el aprendizaje con los resultados | Construirlo directamente en la plataforma |
| **Depende del agente** | Qué teléfonos y marcador usa, qué tan rápido llama, a qué hora, si registra el resultado | Darle herramientas para que hacerlo bien sea lo más fácil |
| **Depende de terceros** | Las compañías de teléfono que firman las llamadas, los servicios que marcan un número como "posible spam", el teléfono del prospecto | Solo se puede influir: usar números limpios, registrados y con poco volumen por número |

### Tres conclusiones de mi investigación

- **Las herramientas de identificación de llamadas no sirven solas.** Mostrar el nombre de la empresa en la pantalla del prospecto ayuda, pero solo si el número ya tiene buena reputación.
- **El SMS antes de la llamada y la voz con inteligencia artificial son primero una cuestión de permiso.** El prospecto tiene que haber aceptado ese canal y saber qué empresa lo va a contactar.
- **Lo primero que construiría es la medición.** Por lo que pude ver, Ecomfy no sabe qué pasó con la llamada salvo que el agente lo anote. Sin un punto de partida confiable, no se puede demostrar que algo mejoró.

---

## 1. Diagnóstico: cómo averiguaría por qué no contestan

### 1.1 Qué significa "contactabilidad"

La palabra se usa de muchas formas. Para no confundirnos, propongo una sola medida:

> **Contacto efectivo a 72 horas** = de los leads que sí se podían contactar, qué porcentaje tuvo una conversación real de al menos 60 segundos en los 3 días siguientes a la entrega.

Dejo fuera los teléfonos que ya estaban mal desde el principio. Ese es un problema de calidad del lead, no de la llamada, y mezclarlos hace que no se vea la causa de cada cosa.

### 1.2 Dónde se puede perder la llamada

Una llamada puede fallar en seis puntos distintos, y cada uno tiene una causa y una solución diferentes. Por eso propongo diagnosticar tramo por tramo y no con una sola tasa.

```mermaid
flowchart LR
  A["Lead entregado"] --> B["¿El teléfono sirve?"]
  B --> C["¿Se llamó a tiempo?"]
  C --> D["¿La llamada llegó?"]
  D --> E["¿Cómo se vio en el teléfono?"]
  E --> F["¿Contestó?"]
  F --> G["¿Hubo conversación?"]
```

| Tramo | Qué me preguntaría | Cómo lo averiguaría | Quién lo controla |
|---|---|---|---|
| El teléfono sirve | ¿Existe, está activo, es celular o fijo, no cambió de dueño? | Consultar un servicio que verifica el número y la lista oficial de números reasignados | Ecomfy |
| Se llamó a tiempo | ¿Cuántos minutos pasaron desde la entrega hasta el primer intento? | Comparar la hora de entrega con la hora del primer intento | El agente |
| La llamada llegó | ¿La compañía de teléfono la bloqueó o no se completó? | Revisar los registros de llamadas y si la llamada salió firmada como legítima | Terceros |
| Cómo se vio | ¿Salió como "Posible spam", como número desconocido o con el nombre de la empresa? | Hacer llamadas de prueba a teléfonos de AT&T, Verizon y T-Mobile | Terceros (influye el agente) |
| Contestó | ¿Respondió? ¿A qué hora y qué día contesta más gente? | Medir respuestas por hora, día, estado y número | El agente, con recomendación de Ecomfy |
| Hubo conversación | ¿Duró lo suficiente para ser real? | Duración de 60 segundos o más | El agente |

### 1.3 Qué haría en las primeras dos semanas

1. **Revisar la reputación de los números** que usan entre 20 y 30 agentes: cuántas llamadas hacen por número y si aparecen marcados como spam.
2. **Hacer llamadas de prueba** desde esos números a los tres operadores principales y anotar cómo se ven.
3. **Preguntar a los agentes** qué marcador usan, cuántos números tienen, si los cambian seguido, si llaman desde su celular personal y cuánto tardan en llamar.
4. **Revisar leads del último mes** para saber cuántos ya tenían un teléfono malo cuando se entregaron.
5. **Cruzar con reembolsos y quejas** por "número desconectado" y "estado incorrecto", temas que ya aparecen en las preguntas frecuentes de la App.

---

## 2. Mis hipótesis sobre las causas

Estas son las seis causas que considero más probables, ordenadas de la más a la menos probable según lo que investigué. Para cada una indico qué vería si fuera cierta.

| # | Hipótesis | La confirmaría si... |
|---|---|---|
| 1 | **Los números de los agentes ya están "quemados"**: hacen demasiadas llamadas desde un mismo número, los cambian para esquivar etiquetas o nunca los registraron | Más del 20% de los números revisados aparecen como spam en algún operador |
| 2 | **Se llama tarde.** Un prospecto que acaba de pedir información contesta mucho más que uno que lleva horas esperando | La mitad de los agentes tarda más de 15 minutos en el primer intento y las respuestas caen rápido con el tiempo |
| 3 | **Parte de los leads nunca se pudo contactar**: teléfonos inválidos, desconectados o que cambiaron de dueño | Más del 5% de los leads revisados tienen un teléfono malo desde el inicio |
| 4 | **El prospecto no sabe quién lo llama.** Dio permiso a una marca, pero lo llama un desconocido desde un número local sin nombre | Contestan más cuando reciben un aviso antes; hay quejas del tipo "no sé quién es" |
| 5 | **Se llama a la hora equivocada**: por el código de área en vez del estado donde vive, o siempre a la misma hora | Hay diferencias grandes de respuesta entre franjas que hoy no se aprovechan |
| 6 | **Los mensajes no se detienen**: alguien que ya compró o pidió que lo dejen en paz sigue recibiendo llamadas, lo que genera quejas y más etiquetas de spam | Se detectan llamadas después de una baja o de una venta |

Los porcentajes que uso como umbral (20%, 15 minutos, 5%) son puntos de partida míos para decidir si una hipótesis merece atención. Los ajustaría con los datos reales de Ecomfy.

---

## 3. La solución: el circuito cerrado

![Circuito de contactabilidad: 7 etapas y 2 retroalimentaciones](img/circuito.png)

El lead avanza de la etapa 1 a la 6. La etapa 7 cierra el circuito: usa los resultados para **mejorar la prioridad de los próximos leads** y para **calificar a los proveedores de leads**. Antes de cada llamada o mensaje propongo una revisión de cumplimiento, no solo cuando el lead entra, porque los horarios, los límites de intentos y las bajas cambian en el camino.

### Etapa 1 · Que ningún lead se pierda

- **Una sola puerta de entrada** para formularios propios, afiliados, llamadas entrantes y otros proveedores. No aceptaría archivos subidos a mano, porque llegan tarde y no se puede seguir su rastro.
- **Datos mínimos obligatorios**: nombre, teléfono, correo, código postal, estado, fecha y hora, de dónde vino, el texto exacto que aceptó el prospecto, el certificado que prueba ese permiso (TrustedForm o Jornaya), su IP y la página donde se registró.
- **Confirmación de recibido**: cada lead recibe un número de seguimiento. Si algo falla, queda en una lista para reintentar. Nunca se descarta en silencio.
- **Guardar la prueba del permiso** por lo menos 4 años (el plazo que tienen las personas para demandar bajo la ley TCPA) más un margen.
- **Cuadre diario**: comparar los leads que cada afiliado dice haber enviado con los que realmente se recibieron. Toda diferencia se investiga.

### Etapa 2 · Revisar una sola vez y bien

- Dejar el teléfono y el correo en un formato estándar.
- **Detectar repetidos**: si la misma persona llega por dos fuentes, es un solo lead. No se vuelve a empezar de cero: suma una señal de interés y se guardan los permisos de cada fuente.
- **Revisar el teléfono**: si es celular, fijo o internet; si está activo; y si cambió de dueño según la lista oficial de la FCC.
- **Revisar el permiso**: que corresponda a ese teléfono, que nombre a la empresa que va a contactar y que cubra los canales que se usarán (llamada, SMS, voz automática).
- **Cruzar con las listas de "no llamar"**: la nacional, las de cada estado y la propia.
- **Definir cómo se puede contactar**: qué canales, en qué horario y cuántos intentos máximos.

Cada lead saldría con uno de tres estados: **contactable**, **solo correo** (no tiene permiso para llamar) o **en revisión** (alguien lo revisa a mano o se devuelve al proveedor). Un lead con teléfono malo no se entrega como si fuera bueno, lo que además reduce los reembolsos.

### Etapa 3 · Decidir a quién llamar primero

Cada lead recibiría un puntaje que combina **qué tan probable es que conteste**, **qué tan probable es que compre** y **cuánto vale el cliente**. Se calcula solo con leads que ya pasaron la revisión de cumplimiento.

Lo que ayuda a saber si alguien va a contestar:

- **Qué tan reciente es**: los minutos desde que pidió información.
- **Calidad del teléfono**: tipo de línea, si cambió de dueño.
- **Historial**: si contestó antes, a qué hora y por qué canal.
- **De dónde vino**: algunas fuentes dan mejores contactos.
- **El momento**: la hora local del prospecto y cuándo suele contestar la gente de su estado.
- **El número de salida**: si un número está marcado como spam, no se usa.

Ecomfy entregaría este puntaje y la **mejor hora sugerida** junto con el lead. Así el agente sabe a quién llamar primero y cuándo.

### Etapa 4 · Asignar un dueño y un plazo

| Cola | Qué leads entran | Tiempo para el primer intento | Si se pasa el tiempo |
|---|---|---|---|
| **P1 Caliente** | Lead recién llegado, alguien que devolvió la llamada o respondió un SMS | 5 minutos o menos | Pasa a otro agente disponible y se envía un SMS con enlace para agendar (si hay permiso) |
| **P2 Tibio** | Lead del día sin contacto | 60 minutos o menos | Entra a la secuencia estándar |
| **P3 Nutrición** | Puntaje bajo o secuencia agotada | El mismo día hábil | Recibe mensajes automáticos, poco frecuentes |

Estos tiempos son un punto de partida mío y los ajustaría con lo que se vea en las primeras dos semanas.

- **Un solo dueño por lead.** Esto es coherente con lo que ya promete Ecomfy: leads 100% exclusivos.
- **Reglas de asignación**: producto, idioma, licencia del agente en el estado del prospecto y disponibilidad.
- **Horarios legales**: nunca se programa un intento fuera del horario permitido en el estado del prospecto. Se pasa a la siguiente hora válida.

### Etapa 5 · Una secuencia ordenada de contacto

Ejemplo para un lead caliente que aceptó llamadas y SMS:

| Cuándo | Canal | Qué se hace |
|---|---|---|
| Minuto 0 | SMS | Mensaje corto: quién va a llamar, desde qué número y por qué. Incluye cómo pedir que no se le escriba más |
| Minutos 1 a 5 | Llamada | Primer intento, desde el número de marca |
| Si no contesta | SMS | Enlace para agendar y el número para devolver la llamada |
| Mismo día, otra hora | Llamada | Segundo intento en un horario distinto |
| Día 1 | Correo | Resumen de lo que pidió y enlace para agendar |
| Días 2 y 3 | Llamada y SMS | Intentos en la hora en que más gente contesta |
| Día 5 | SMS o correo | Último mensaje para confirmar si sigue interesado. Después pasa a nutrición |

Reglas que debe respetar:

- **Máximo de intentos por estado**: en Florida, Maryland, Nueva Jersey, Oklahoma y Oregón la ley limita a 3 llamadas o mensajes cada 24 horas. Se cuentan llamadas y SMS juntos.
- **Un solo número**: se llama y se escribe desde el mismo número de marca, que además sirve para que el prospecto devuelva la llamada.
- **Cambiar de hora**: si no contestó a una hora, el siguiente intento va a otra.
- **Marcador automático**: si un marcador llama a varios a la vez, como máximo el 3% de las llamadas contestadas pueden quedar sin agente.
- **Mensaje de voz**: corto, con el nombre de la marca y el número para devolver. Los mensajes de voz sin timbre cuentan como llamada para la ley.

### Etapa 6 · Parar a tiempo

| Si pasa esto | Entonces |
|---|---|
| Responde un SMS o correo con interés | Se pausan los mensajes automáticos y lo atiende su agente |
| Devuelve la llamada | Es prioridad máxima: suena primero su agente y, si no contesta, otros agentes disponibles. Fuera de horario, deja mensaje y se agenda |
| Agenda una cita | Se cancelan los demás intentos y solo recibe el recordatorio |
| Pide que lo dejen en paz, por cualquier medio | Se detiene todo, en todos los canales, sistemas y proveedores |
| Número equivocado o que cambió de dueño | Se saca el teléfono y se baja la calidad de la fuente |
| Compra | Sale de toda secuencia de ventas |

- **Un aviso para todos**: cuando algo de esto pasa, se avisa al marcador, al SMS, al correo, al CRM y a los proveedores externos. Meta: **menos de 60 segundos**.
- **Qué se cancela**: si alguien pide que lo dejen en paz ante un mensaje de ventas, se cancelan todos los mensajes de ventas de la empresa.
- **Plazo legal**: hay hasta 10 días hábiles para procesarlo. La meta que propongo es hacerlo al instante.

### Etapa 7 · Aprender de cada intento

Cada intento termina con un resultado de una lista única, igual para todos los agentes y canales: contactado con interés, contactado sin interés, cita agendada, venta, no contesta, buzón de voz, número equivocado, desconectado, pidió baja o reprogramado.

| Lo que se aprende | Para qué se usa | Cada cuánto |
|---|---|---|
| Resultado de cada intento | Mejorar el puntaje de prioridad, probando un modelo nuevo contra el actual | Mensual |
| Contacto, ventas y calidad del permiso por fuente | Decidir con qué proveedor de leads seguir, renegociar o terminar | Semanal |
| Respuestas por hora, día y estado | Ajustar los mejores horarios | Semanal |
| Respuestas y etiquetas de spam por número | Retirar o arreglar números con problemas | Semanal (diario en campañas grandes) |
| Pruebas de textos de SMS, cadencia y guion | Quedarse con lo que funciona | Con cada prueba |
| Bajas y quejas por campaña | Alertas de cumplimiento y ajuste de la frecuencia | Diario |

**Regla que defendería para la inteligencia artificial:** la IA sugiere el orden, pero la revisión de cumplimiento decide. La IA nunca puede autorizar un contacto que la revisión bloqueó, no puede usar datos protegidos (como raza o religión) ni sustitutos, y debe poder explicar por qué priorizó a cada lead.

---

## 4. Lo que investigué

### 4.1 Las alternativas del enunciado y mi opinión sobre cada una

| Alternativa | Mi conclusión | Con qué condición |
|---|---|---|
| **Mostrar el nombre de la empresa al llamar** (branded calling) | Sí, con condiciones | Solo con números propios, registrados y de buena reputación. No llega a todos los operadores ni a todos los teléfonos. La FCC propone hacerlo obligatorio, pero hoy no lo es |
| **Cuidar la reputación de los números** | Sí, mantener | Registrar cada número ante los servicios que etiquetan spam (por ejemplo, Free Caller Registry), medir cuánta gente contesta por número y no cambiar de número para esquivar etiquetas |
| **Firma de la llamada** (STIR/SHAKEN) | Sí, con ajustes | No se registra uno mismo: la firma la pone la compañía de teléfono. Lo que sí se controla es usar números a nombre de la empresa y exigir en el contrato el nivel más alto de firma (nivel A) |
| **Mejorar cómo se marca** | Sí, con ajustes | Ritmo según los agentes disponibles y límites de intentos por estado |
| **Devolver llamadas y agendar** | Sí, mantener | Un número de devolución que muestre la marca y un enlace para agendar. Las devoluciones tienen máxima prioridad |
| **SMS antes de la llamada** | Sí, con condiciones | Solo si el prospecto aceptó SMS de esa marca. Requiere registro de mensajes comerciales (A2P 10DLC) y cómo darse de baja en cada mensaje |
| **Mejores horas para llamar** | Sí, mantener | Según el estado donde vive y su zona horaria real, no su código de área. Siempre dentro del horario legal más estricto |
| **Inteligencia artificial** | Sí, con condiciones | Para ordenar y decidir el siguiente intento, sí. Una voz generada por IA cuenta como voz automática y exige permiso previo |
| **Conectar con proveedores de telefonía** | Sí, con ajustes | Que avisen en tiempo real (nada de archivos subidos a mano) y que se conecten al aviso de "dejar de contactar" |

### 4.2 Lo que encontré que falta

Además de esas alternativas, identifiqué siete piezas que no aparecen en el enunciado y que son las que evitan que los leads se escapen o que el volumen se vuelva un riesgo legal:

| Pieza | Para qué sirve |
|---|---|
| Una sola puerta de entrada y cuadre diario | Detecta leads que el afiliado dice haber enviado y nunca llegaron |
| Detectar el mismo prospecto en varias fuentes | Se trabaja una sola vez y con un solo dueño |
| Revisión de cumplimiento antes de cada intento | Ningún intento sale sin permiso válido, sin revisar listas, fuera de horario o pasado el límite |
| Tiempo máximo para el primer intento | Define cuánto puede esperar un lead caliente y qué pasa si nadie lo toma |
| Aviso inmediato de "dejar de contactar" | Una respuesta, una baja o una venta detiene todo en todos los sistemas |
| Lista única de resultados | Si cada agente usa sus propias palabras, el sistema no puede aprender |
| Calificar a los proveedores de leads | Se paga, renegocia o corta según qué tan contactables son sus leads, no solo por cantidad |

---

## 5. Qué le propongo construir a Ecomfy

La solución tiene dos capas.

**Capa 1 · Lo que Ecomfy controla de principio a fin (incluido en la plataforma)**

1. **Entrada única y revisión antes de entregar**: verificar el teléfono, las listas de "no llamar" y el permiso. El agente solo recibe leads contactables, y los malos no se cobran.
2. **Puntaje y mejor hora para llamar**, visibles en el panel y en la alerta.
3. **Alerta de primer intento**: aviso inmediato, cuenta regresiva y un botón de "llamar" dentro de la App que además registra el intento.
4. **Resultado en un toque**: al terminar, el agente elige de una lista cómo le fue.
5. **Aviso de "dejar de contactar"** para todos los canales que pasan por Ecomfy.

**Capa 2 · Herramientas de contacto (opcionales para el agente)**

Convierten en algo sencillo lo que hoy depende de cada agente:

6. **Números de marca administrados por Ecomfy**: números locales a nombre de Ecomfy, registrados ante los servicios de reputación, con el nombre de la empresa en pantalla donde sea posible y con pocas llamadas por número.
7. **SMS previo y número de devolución**: un aviso de quién va a llamar y desde qué número, y un número al que el prospecto puede devolver la llamada, que lo conecta con su agente.
8. **Vigilancia de reputación**: cada número se revisa continuamente y se retira si recibe una etiqueta de spam.

La capa 2 ataca las dos hipótesis más fuertes (números quemados y prospectos que no saben quién llama), sin pedirle al agente que sea experto en telefonía.

### Cómo convertirlo en un producto

Esta propuesta se puede incluir o vender dentro de la plataforma así:

| Parte | Cómo se ofrecería | Por qué tiene sentido |
|---|---|---|
| Revisión del lead, puntaje, alerta, resultado y aviso de "dejar de contactar" | Incluido en la plataforma, como diferenciador | Hoy el agente ya paga $97 al mes y recarga saldo; menos leads malos y mejor contacto aumentan su retorno y su permanencia |
| Números de marca y vigilancia de reputación | Cargo mensual por número, más uso | Es un costo real para Ecomfy (números, registro, monitoreo) y un valor claro para el agente |
| SMS previo y número de devolución | Cobro por uso | Tiene costo por mensaje y por minuto, y beneficia directamente al agente |
| Panel comparativo por agente y por equipo | Plan para equipos y agencias | Las agencias y líderes de equipo ya piden visibilidad del rendimiento |

Mi argumento comercial es simple: en las preguntas frecuentes de la App, el agente ya pregunta cómo mejorar su contactabilidad y por qué su llamada sale como spam. Ecomfy puede responder a eso con un producto, no solo con una guía.

### El puente con el Reto 2: el motor de distribución ya es el componente de devolución

El número de devolución de la capa 2 no necesita un sistema nuevo. El prospecto que no contestó y devuelve la llamada es una **llamada entrante más**, y el simulador del Reto 2 (carpeta `backend/`) ya sabe repartirla: suena a todos los agentes elegibles a la vez, gana el primero que acepta, y la asignación única la garantiza la base de datos.

Para que no se pierda quien llama y nadie lo atiende, el motor ya incluye lo siguiente (implementado y probado, ver [ADR 0006](../adr/0006-devolucion-de-llamada.md)):

- **Devolución de llamada.** Una llamada que termina sin atenderse (sin agentes, sin respuesta o si el prospecto cuelga esperando) deja una tarea que un agente de esa campaña toma, resuelve o suelta. Si dos agentes la toman a la vez, gana uno solo.
- **Cierre automático.** Si el prospecto vuelve a llamar antes de que alguien lo llame, la tarea se cierra sola y su llamada entra al reparto: nadie le devuelve una llamada que él ya hizo.
- **Lista única de resultados** (contactado interesado, contactado no interesado, no contestó, número equivocado, no contactar), la que la etapa 7 necesita para aprender.
- **Aviso de «no contactar».** Si el resultado es «no contactar», se cancelan las demás devoluciones abiertas de ese número, en cualquier campaña (etapa 6, en el alcance de este motor).
- **Medición.** Cuántas devoluciones nacen, cuántas se toman, cuántas se resuelven y cuántas logran hablar con el prospecto (panel y `/api/metrics`).

Lo que **sigue siendo propuesta** y no está construido: el SMS de aviso (necesita el consentimiento verificado de la etapa 1 y un proveedor con registro A2P 10DLC), que suene primero el agente dueño del lead y solo después los demás, y conectar con un proveedor real. El motor ya está preparado para recibir un número de devolución: se publica como cualquier otro número y su llamada entra por el mismo camino que las demás.

---

## 6. Arquitectura y componentes

```mermaid
flowchart LR
  subgraph Entrada
    F["Formularios propios"]
    AF["Afiliados"]
    IN["Llamadas entrantes"]
  end
  subgraph Ecomfy
    ING["Entrada única<br/>con confirmación"]
    VAL["Revisión<br/>teléfono · listas · permiso"]
    ID["Detectar repetidos"]
    SC["Puntaje"]
    RT["Asignación<br/>un dueño + plazo"]
    CG["Revisión de cumplimiento<br/>antes de cada intento"]
    OR["Secuencias<br/>de contacto"]
    SB["Aviso de<br/>dejar de contactar"]
    EV[("Registro de eventos<br/>y resultados")]
    REP["Vigilancia de<br/>reputación"]
  end
  subgraph Agente
    APP["Ecomfy App<br/>alerta · llamar · resultado"]
    DI["Marcador propio"]
  end
  subgraph Terceros
    CP["Proveedor de telefonía<br/>voz · SMS · números"]
    BR["Nombre de empresa<br/>en pantalla"]
    AN["Servicios que<br/>etiquetan spam"]
  end
  F --> ING
  AF --> ING
  IN --> ING
  ING --> VAL --> ID --> SC --> RT --> APP
  APP --> CG --> OR --> CP
  DI -. avisos .-> EV
  CP --> EV
  CP --> BR
  REP --> AN
  REP --> EV
  EV --> SB --> OR
  SB -. detener .-> DI
  EV --> SC
  EV -. calificación .-> ING
```

| Pieza | Qué hace |
|---|---|
| Entrada única | Recibe todos los leads por una puerta, confirma cada uno y reintenta lo que falle |
| Revisión | Verifica teléfono, listas de "no llamar" y permiso |
| Detectar repetidos | Une los registros del mismo prospecto sin perder ningún permiso |
| Puntaje | Calcula a quién llamar primero. Empezaría con reglas simples y pasaría a un modelo cuando haya de 8 a 12 semanas de resultados |
| Asignación | Elige el dueño según licencia, disponibilidad y plazo, y escala si se vence |
| Revisión de cumplimiento | Confirma permiso, listas, horario y límite antes de cada intento. Si no responde, no se contacta |
| Secuencias | Ejecuta el plan de contacto según los permisos de cada lead |
| Aviso de "dejar de contactar" | Avisa a todos los sistemas en menos de 60 segundos |
| Registro de eventos | Guarda cada intento y resultado con su hora. Es la fuente de todas las métricas |
| Vigilancia de reputación | Revisa cada número y retira los que reciben etiquetas |

**Sobre los marcadores de los agentes:** no propongo reemplazarlos. Ecomfy les ofrecería avisos automáticos (lead entregado, lead que debe detenerse) y recibiría de ellos el intento y el resultado. Para quienes no puedan conectarse, el botón de llamar de la App es el camino que se puede medir.

---

## 7. Proveedores y cuánto cuestan

Son cifras aproximadas para dimensionar, no precios cerrados. **Antes de comprometer presupuesto hay que pedir cotización**, porque los precios cambian y casi todos dependen del volumen.

| Qué se necesita | Opciones | Costo aproximado |
|---|---|---|
| Verificar que un teléfono sirve | Twilio Lookup, Telnyx Number Lookup | Desde una fracción de centavo hasta 1 centavo por consulta |
| Saber si un número cambió de dueño | Base de números reasignados de la FCC | Suscripción según el volumen de consultas |
| Listas de "no llamar" | Registro nacional de la FTC, listas estatales o un servicio que las reúna | Cuota anual según los códigos de área |
| Prueba del permiso del prospecto | TrustedForm, Jornaya | Centavos por certificado |
| Números de teléfono y llamadas | Twilio, Telnyx, Bandwidth | Alrededor de 1 dólar al mes por número y 1 centavo por minuto |
| SMS de marca | El mismo proveedor, más el registro A2P 10DLC | Alrededor de 1 centavo por mensaje, más recargos de operador y un registro inicial de bajo costo con mensualidad |
| Nombre de la empresa en pantalla | First Orion, Hiya Connect, TNS, Numeracle | Centavos por llamada entregada, o un contrato empresarial |
| Reputación de los números | Free Caller Registry, Numeracle, monitoreo de Hiya y TNS | Gratis o pocos dólares al mes por número |

---

## 8. Viabilidad, complejidad y prioridad

| Qué hacer | Cuánto ayuda | Qué tan difícil es | ¿Depende de terceros? | Orden |
|---|---|---|---|---|
| Medir: botón de llamar y lista de resultados | Hace posible todo lo demás | Baja | No | 1 |
| Revisar el lead antes de entregarlo | Medio: baja los leads malos y los reembolsos | Baja | Servicios de verificación | 1 |
| Alerta de primer intento | Alto, si se confirma que se llama tarde | Baja | No | 1 |
| Aviso de "dejar de contactar" | Medio, y clave para cumplir la ley | Media | Marcadores de los agentes | 2 |
| Números de marca con vigilancia | Alto, si se confirma que hay números quemados | Media | Proveedor de telefonía y servicios de reputación | 2 |
| SMS previo y número de devolución | Alto, si se confirma que no saben quién llama | Media | Proveedor, registro de SMS, permisos | 2 |
| Nombre de empresa en pantalla | Medio: no llega a todos | Media | Proveedor y operadores | 3 |
| Puntaje con modelo | Medio, mejora con el tiempo | Alta | No, pero necesita datos | 3 |
| Voz con inteligencia artificial | Incierto | Alta | Requiere permiso específico | Por ahora no |

---

## 9. Cómo mediría el éxito

Tres señales dicen si el circuito está realmente cerrado: **ningún lead se pierde en la entrada**, **el primer intento sale dentro del plazo** y **todo se detiene en menos de 60 segundos**. El resto mide cuánto rinde.

| Qué se mide | Cómo se calcula | De dónde sale el dato | Meta inicial |
|---|---|---|---|
| **Leads perdidos en la entrada** | Leads que el afiliado dice haber enviado menos los recibidos | Reporte del afiliado y registro de entrada | 0 sin explicar |
| Leads con permiso válido | Leads con certificado válido ÷ leads recibidos, por fuente | Revisión del permiso | Punto de partida y meta por fuente |
| Leads repetidos entre fuentes | Leads unidos ÷ leads recibidos, por fuente | Detección de repetidos | Punto de partida |
| Teléfonos inválidos | Teléfonos malos ÷ leads recibidos, por fuente | Verificación de teléfonos | Punto de partida, a la baja |
| Tiempo hasta el primer intento | Mediana y percentil 90 de (primer intento − entrega) | Hora de entrega y botón de llamar o aviso del marcador | Dentro del plazo de cada cola |
| **Primeros intentos a tiempo** | Leads con primer intento a tiempo ÷ leads de la cola | Igual que el anterior | 90% o más en leads calientes |
| **Contacto efectivo a 72 horas** | Leads con conversación de 60 s o más en 72 h ÷ leads contactables | Registros de llamadas de los números Ecomfy y resultados | Punto de partida. Es la medida principal |
| Respuesta por número | Llamadas contestadas ÷ intentos, por número | Registros de llamadas | Retirar los números muy por debajo del promedio |
| Números con etiqueta de spam | Números etiquetados ÷ números en uso | Vigilancia de reputación | 0% |
| Intentos por contacto logrado | Intentos totales ÷ contactos efectivos | Registros y resultados | A la baja cada mes |
| **Tiempo en detener todo** | Segundos entre la respuesta o baja y la pausa en todos los sistemas | Registro de eventos | Menos de 60 s |
| Intentos fuera de horario o pasados del límite | Conteo semanal | Revisión de cumplimiento | 0 |
| Bajas y quejas | Bajas y quejas ÷ leads contactados | Aviso de baja y soporte | Alerta si suben |
| Costo por contacto y por venta | Costo de la fuente ÷ contactos o ventas | Facturación y resultados | Base para decidir con qué fuente seguir |

Para el negocio de Ecomfy sumaría dos más: **reembolsos por teléfonos inválidos** (deben bajar) y **permanencia de los agentes** que usan las herramientas frente a los que no.

---

## 10. Plan de implementación

![Hoja de ruta: 4 fases y 3 puertas en 16 semanas](img/hoja-de-ruta.png)

Primero los cimientos. En cada puerta hay una condición que debe cumplirse antes de seguir: **si hay leads perdidos o si detener tarda más de 60 segundos, no se aumenta el volumen ni se agregan canales**.

| Fase | Semanas | Qué se hace | Para pasar a la siguiente |
|---|---|---|---|
| **0 · Diagnóstico** | 1–2 | Inventario de fuentes, revisión de los textos de permiso, diagnóstico de campo (sección 1.3), punto de partida de las métricas, botón de llamar y lista de resultados en la App | Fuentes y textos revisados y punto de partida medido |
| **1 · Cimientos** | 3–6 | Entrada única, revisión de leads y de cumplimiento, aviso de "dejar de contactar" | Cero leads perdidos y detención en menos de 60 s |
| **2 · Ejecución** | 7–10 | Colas con plazos, secuencias de contacto, números de marca, SMS previo y número de devolución (piloto con un grupo de agentes) | 90% o más de primeros intentos a tiempo |
| **3 · Mejora** | 11–16 | Puntaje con modelo, calificación de proveedores, pruebas de SMS, cadencia y guion | Mejora comprobada frente al grupo de control |

---

## 11. Regulación que tuve en cuenta (a noviembre de 2026)

La revisión de cumplimiento se haría antes de cada intento.

| Regla | Qué pide |
|---|---|
| **Permiso previo por escrito** | Para llamar o escribir con marcador automático o voz automática (incluida la de IA) con fines de ventas. El texto debe decir quién va a contactar |
| **Dejar de contactar** | Se puede fijar una forma única de pedir la baja si se explica claramente en cada llamada o mensaje. Si no, vale cualquier forma razonable. En SMS valen: stop, quit, end, revoke, opt out, cancel y unsubscribe. Plazo máximo: 10 días hábiles |
| **Alcance de la baja** | Si la pide ante un mensaje de ventas, se cancelan todos los mensajes de ventas de la empresa |
| **Listas de "no llamar"** | La nacional, las de cada estado y la propia. La baja interna también alcanza a empresas afiliadas cuando el cliente lo esperaría |
| **Horarios** | De 8:00 a 21:00, hora local del prospecto. Oregón: de 8:00 a 20:00 (también para textos). Texas: de 9:00 a 21:00 de lunes a sábado y de 12:00 a 21:00 el domingo. Manda la regla más estricta |
| **Límite de intentos** | 3 cada 24 horas en Florida, Maryland, Nueva Jersey, Oklahoma y Oregón |
| **Marcador automático** | Máximo 3% de llamadas abandonadas por campaña en 30 días y conectar con un agente en 2 segundos |
| **SMS de ventas** | Registro A2P 10DLC de la marca y la campaña, y cómo darse de baja en cada mensaje |
| **Lo que hacen terceros** | La empresa responde por lo que afiliados, agentes y marcadores hagan en nombre de la marca: contratos, auditorías y avisos de baja compartidos |

**Lo que sigue cambiando:** la FCC recibe comentarios hasta el 28 de diciembre de 2026 para acortar el plazo de baja (por ejemplo, a 7 días hábiles) y exigir SMS en doble vía. También propone que se muestre el nombre verificado de la empresa. En Texas, la ley ahora incluye textos y permite demandas de hasta 5,000 dólares por infracción.

**Importante:** no soy abogado y esto no es asesoría legal. Estas reglas deben validarse con un abogado especializado en TCPA antes de implementar nada.

---

## 12. Qué datos les pediría y qué supongo mientras tanto

**Datos que le pediría a Ecomfy:**

| Dato | Para qué |
|---|---|
| Leads entregados por fuente, con hora de captura y de entrega | Saber si se llama tarde y tener el punto de partida |
| Estados que los agentes marcan en el CRM | Punto de partida de contacto |
| Reembolsos y reclamos por número desconectado o estado incorrecto | Saber cuántos leads tenían teléfono malo |
| Live Calls: entrantes, contestadas, de más de 20 segundos y abandonadas | Ver cómo se comporta un prospecto que sí quiere hablar |
| Números de salida de una muestra de agentes | Revisar su reputación |
| Encuesta a agentes: marcador, números, cambios, tiempo al primer intento | Entender cómo trabajan hoy |
| Textos de permiso de cada fuente | Saber si el SMS previo es posible |
| Bajas y quejas por campaña | Ver si los mensajes no se detienen a tiempo |

**Lo que supongo mientras no tengo esos datos:**

- Los leads son consumidores de Estados Unidos, de varias fuentes (tráfico propio y afiliados), con certificado de permiso.
- Quien contacta es un agente con licencia, desde su marcador y sus números. Según lo que vi en la información pública, Ecomfy hoy no ve el resultado de la llamada.
- No hay un punto de partida confiable de contactabilidad, porque depende de que cada agente lo registre.
- Los textos de permiso actuales podrían no nombrar a la marca que llama ni cubrir SMS. Lo confirmaría en la fase 0.
- No se usará voz con IA en esta etapa.
- Los precios de la sección 7 son aproximados y los validaría con cotización.

**Preguntas que me gustaría que Ecomfy me respondiera:**

- ¿Los leads de la App vienen solo de tráfico propio o también de afiliados?
- ¿Qué marcadores usan los agentes y pueden avisar en tiempo real?
- ¿Los textos de permiso nombran a la marca que llama y cubren SMS?
- ¿Ecomfy tiene números a su nombre y qué nivel de firma tienen?

---

## 13. Si mañana me dan la responsabilidad de subir la contactabilidad un 30%

**Contra qué número lo mediría.** Contra el **contacto efectivo a 72 horas** (sección 1.1), medido durante las dos primeras semanas en un grupo piloto de agentes que llaman a través de Ecomfy (con el botón de llamar o con números de Ecomfy). Es el único grupo donde se ve qué pasó de verdad con cada llamada. El 30% es relativo: si hoy el resultado fuera 25%, la meta sería 32.5%. No usaría como punto de partida lo que los agentes reportan, porque depende de cuánto anota cada uno.

**Qué desarrollaría primero, en este orden:**

1. **Medir** (semanas 1 y 2): botón de llamar, números de Ecomfy para el piloto y una lista única de resultados. Sin esto no se puede demostrar el 30%.
2. **Revisar el teléfono antes de entregar el lead**: quita los números muertos, baja los reembolsos y solo depende de Ecomfy.
3. **Alerta con plazo de 5 minutos para el primer intento**: ataca la hipótesis de que se llama tarde, que suele ser la palanca más barata.
4. **Números de marca limpios, SMS previo y número de devolución**: atacan los números quemados y que el prospecto no sepa quién llama. Dependen de terceros y de permisos, por eso van después.

**Cómo lo comprobaría.** Compararía agentes que usan las herramientas con un grupo de control parecido, con el tamaño de la muestra definido de antemano. Mediría el contacto efectivo, el tiempo al primer intento, la respuesta por número, y las bajas y quejas, que no deben subir.

**Por qué este orden.** Medir hace visible el problema. Los pasos 2 y 3 son baratos y solo dependen de Ecomfy. El paso 4 puede ayudar más, pero depende de terceros y solo funciona sobre lo anterior. No les prometo el 30%. Lo que sí les prometo es que en seis semanas sabremos qué palanca mueve el resultado, cuánto lo mueve y si vale la pena escalarla.

---

*Fuentes sobre regulación: Nelson Mullins sobre la orden FCC 26-67; Goodwin, TCPA y mini-TCPA. Contexto de negocio: sitios públicos de Ecomfy App y Ecomfy Lead.*
