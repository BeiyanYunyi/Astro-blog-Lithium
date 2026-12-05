---
title: Agentic Coding时代，我如何抄一个产品
date: 2026-12-04 12:20:00
description: 为我的现代中文一简字博客引入基于Pretext与Knuth–Plass断行算法的排印模式
tag:
  - 项目
  - 随笔
image: ../../assets/PreTY.svg
---

## 需求

读者可能会发现，我的博客增加了“Pretext”开关，可以切换博文的排版方式。pretext默认是开启的，关闭后（你现在就可以亲自试试），原本整齐的行尾一下子参差不齐，引号、标点挤压、中西文间距等体验也一下子劣化了。

关与开的区别在于，是把排印（Typography）交给浏览器，还是交给我基于pretext实现的排印系统。我没有把它独立发布的计划，因此不准备给它起名。不过方便起见，下文可以叫它“PreTY”。

PreTY所做的事情可以用一句话概括：在我的博客上，通过恰当的排印技术，实现W3C《[中文排版需求](https://www.w3.org/TR/clreq/)》一文所定义的，中国一次简化体汉字（zh-Hans-CN）的横向排版需求。

这篇文章不准备谈排版需求本身（感兴趣的可以直接读《中文排版需求》），也不准备谈过多的技术细节（都是Codex和Claude Code写的，哪来细节可谈），而是想尽可能地把我在工程中的取舍决策、为何这么做讲清楚。

细心的读者可能已经发现，上文就已经在实践某种方法论了。没错，前文的论述方式与PreTY的开发过程是一样的，也就是通过一个又一个的“是什么”“不是什么”，对模糊的需求进行持续的塑形，最终变成确定的样子。这也就是SDD（Spec-Driven Development，规格驱动开发）的过程。

先来看看开头时我手上有什么。在让Agent实现PreTY之前，我知道的东西有：

- [pretext](https://github.com/chenglou/pretext)，一个能“绕开”浏览器原生排版的，高效的自定义文字测量与排版框架。
- [tiqian](https://github.com/tiqian-cjk/tiqian/)，一个中日韩段落书写器。它在各平台的字体与绘制能力之上，统一处理中文正文里的字体选择、断行、避头尾、标点空间、两端对齐、行内空间分配与行间注。
- [typeset](https://github.com/chenshuo/typeset)，一个基于Python的Knuth-Plass算法实现与教程。Knuth-Plass算法是$\LaTeX$的排版算法。

这三者之中，tiqian是成品，pretext是框架，typeset是成品+教程。

typeset基于Python，不能简单搬上网页。那么，为什么不直接用tiqian呢？

原因在于，当时的tiqian有一些我不满意的地方，并且我清楚地知道，其中有一部分是tiqian的有意识取舍，而非其尚未实现的特性与优化。比如，tiqian是一个多平台的书写器，它的核心用Haxe编写，随后编译到各个语言，这就意味着它比较难对Web平台作针对性优化。比如，tiqian的路线图上有其它国家语言的规划（直排、繁中、日韩语）。又比如，`@tiqian/web-component` 892kB（240kB Gzipped）的[体积](https://bundlejs.com/?q=%40tiqian%2Fweb-component%400.1.0-alpha.21%2Felement)里包含一个122kB（25kB Gzipped）的en-US断词（hyphen）模式表。

而我的博客是使用中国第一次简化汉字的-横向排版的-现代中文-现代英语混排平台，它展示在浏览器上，需要对爬虫和弱网环境友好。

> 规定即否定（Omnis determinatio est negatio）。
> ——《逻辑学》，黑格尔，摘自斯宾诺莎信件

从上面的需求出发，可以形成下面的若干规定（Spec），它们界定了PreTY与他者：

- 纯js实现，只在浏览器上跑，不考虑其它平台
- 不考虑其他国家的汉字排版，也不考虑直排
- 控制体积（尽可能使用浏览器自身能力）
- 不做预渲染（这样无js的浏览器能拿到更可读的html）
- 只对我的博客优化（不考虑我博客以外的情况）

可见，编写 Spec 的过程，实际上是一个不断进行规定与否定的过程。我们从无数种可能的软件形态出发，通过一系列肯定与否定，逐渐勾勒出软件的轮廓。

## 最小可行产品

我的第一个prompt是这样的（Codex，GPT-6.2-Sol Medium）：

> 在BlogPost.astro中引入`@chenglou/pretext`，实现Knuth-Plass算法，处理中文正文里的断行、避头尾、标点空间、两端对齐与行内空间分配，达成类似于LaTeX的排版效果。
> 全过程仅在前端实现，不影响SSR
> 适当调度subagents

有需要修改的代码，有指定引入的框架，有需要使用的算法，有期望实现的效果，最后额外约束SSR行为（当然也约束了预渲染，间接约束了平台），并要求用subagent实现。

但我没有明确给出另一些约束：

我没有要求控制体积。这是因为我已经事先看过[pretext的体积](https://bundlejs.com/?q=%40chenglou%2Fpretext)：94kB（40kB Gzipped）。经验而言，最终体积离这个不会太远。事实也如此，当前PreTY的排版主模块体积是112kB（46kB Gzipped）。

我没有明确要求“不考虑其他国家的排版”。因为PreTY唯一的应用环境是我的博客，在多元、平等、包容（DEI）方面做得一塌糊涂的LLM一般不会额外考虑。

像英文断词适配、中西文间距这样的细节问题，我也没有放在首轮prompt里。这是为了先看初版、此后细调。

初版实现以后，我的第二条prompt如下（附两张图）：

> 图中“冠状病毒已在武汉传播”的引号放在了开头，没避头。
> 图中“Decoder-only”溢出了视口。
> 中西文间可以有间距，宽度为1/8个-1/2个汉字的宽度。具体排多少，由避头尾、标点挤压、行内间距等决定，每行可以不同，但行内需要统一。

这时Agent主动搜了《[中文排版需求](https://www.w3.org/TR/clreq/)》，我才回忆起这个东西的存在。

再把“复用浏览器断词能力”加上，PreTY就像模像样了。“用20%的时间实现80%的功能”的阶段告一段落，下一步是“用80%的时间细抠20%的细节”的阶段。在这一阶段，等待着我的是环境差异，以及无穷无尽的边界情况。

## 进二阶段了

### 引号与标点挤压

在PreTY之前，弯引号有样式问题需要处理。中西文弯引号共用同一个Unicode码点，想让弯引号用中文样式，就需要对它们指定带有中文弯引号样式的字体。此前我的博客已经这么做了：

```css
@font-face {
  font-family: Chinese Quotes;
  src:
    local(PingFang SC Regular), local(PingFang SC), local(SimHei),
    local(Source Han Sans SC);
  unicode-range: U+2018, U+2019, U+201C, U+201D; /* 这是“”‘’的码点 */
}
```

此后，把Chinese Quotes放在博客font family最前即可。这一部分代码来自VitePress。

解决完引号本身的样式，就可以让PreTY解决宽度问题了。在《[移除盘古](/posts/StopPanguing/)》里，我说：

> “……一个空格的宽度也并不一定对应着1/4个汉字。例如在中易宋体（SimSun，Windows里的“宋体”）和绝大多数等宽字体里面就是1/2个。你并不知道读者的系统和字体是什么，所以你无法保证空格的宽度。”

事实上，弯引号（“”）也是如此。苹方的弯引号只占1/2汉字宽，如果不幸使用了西文字体（如Inter），甚至只有1/4。只有像宋体、IBM Plex Sans SC这样的字体，其弯引号才是占一个汉字宽的——而这又会带来标点挤压的问题。

如果不作任何挤压处理，苹方下，一个冒号+前引号组合（`：“`）占1.5个汉字宽，在宋体和IBM Plex Sans SC里，它占2个。可见，如果没有额外的标点挤压和连字机制，只调整字体里单个符号的宽度，那么“引号宽度”和“冒号+引号（也包括其他组合）”宽度就无法兼顾。

对比，我的prompt如下：

> 引号单独存在时需要占一个完整汉字宽（前引号右对齐、后引号左对齐），和其它标点在一起时要做标点挤压

这样许愿时我是有些忐忑的。因为想做标点挤压能力，就需要知道读者设备上对应字形的实际宽度，而非字体给出的字宽（包含空白）。不过，结果很令我振奋：我们可以通过canvas context的measureText，得到字形的实际宽度（actualBoundingBoxLeft和actualBoundingBoxRight）。

### 拉出来遛遛

我不准备把PreTY单独发包，PreTY对我的博客高度定制，PreTY与tiqian也不存在竞争关系。因此，我可以放心大胆地去和tiqian的开发者交流，看看他们都踩过哪些坑。印象比较深刻的有几个，分别是下划线间断、选区样式，和letter-spacing。

![下划线间断](https://s3.penclub.club/alist/blog/PreTY-1.png "下划线间断")

![选区样式](https://s3.penclub.club/alist/blog/PreTY-2.png "选区样式")

下划线间断是最好修的，选区样式需要比较细致的hack。具体如何，可以让Agent阅读代码并解释，此处按下不表。

letter-spacing是一个不需要怎么修，但很“阴”的问题。此前，为了调整各字间距（从而对齐行尾），我会在每个字之间插入这样的一个空白span：

```html
<span
  class="print:hidden"
  aria-hidden="true"
  style="margin-inline-end: 0.0232705px;"
  data-blog-typeset-edit=""
></span>
```

一个显而易见的优化是，对于一段连续的文字，如果它们间的空白相等，就可以把这些文字放在同一个span里，并指定letter-spacing，从而显著减少元素数量。我观察tiqian的排版方式发现了这一点，并要求Agent跟进了实现。

然而，与tiqian开发者交流以后，我才发现tiqian已经弃用了这种方式。原因在于，CSS最近修改了[letter-spacing的语义](https://drafts.csswg.org/css-text-3/#letter-spacing-property)！此前，letter-spacing会被应用在每个字母的后面，而新的语义则要求spacing被均分于字母前后，且首尾不再展示。很显然，这在未来的相当长一段时间内都会引起混乱。

PreTY有闭环控制机制，因此能保持行尾对齐、拿到合理的排版。但letter-spacing优化并不显著，提升不过个位数毫秒，因此我还是去掉了。

在向tiqian开发者请教踩坑点的同时，我也向他们提供了tiqian各耗时点的数据，并促成了tiqian的优化。有道：“众人抬柴火焰高”。

## 约束实现了吗？

全部实现。

| 约束项                          | PreTY（[f347f76](https://github.com/BeiyanYunyi/Astro-blog-Lithium/commit/f347f7692814c016cf9d2d86b680b32840464b06)） | tiqian（0.1.0-alpha.21） |
| :------------------------------ | :-------------------------------------------------------------------------------------------------------------------- | :----------------------- |
| 前端JS体积                      | 115.8kB（48.0kB gzip）                                                                                                | 876.6kB（229.3kB gzip）  |
| 首次排版（1440px，ms）          | 160                                                                                                                   | 407                      |
| 视口宽度变化（1440→1100px，ms） | 57                                                                                                                    | 181                      |
| 视口宽度变化（390→430px，ms）   | 36                                                                                                                    | 214                      |
| 全文DOM节点数（1440px／390px）  | 2,555 ／ 3,949                                                                                                        | 3,673 ／ 4,437           |
| 浏览器特性                      | Canvas、ResizeObserver、Intl.Segmenter                                                                                | Canvas、ResizeObserver   |
| 预渲染能力                      | 否（不在计划中）                                                                                                      | 是                       |
| 跨平台                          | 否（不在计划中）                                                                                                      | 是                       |
| 可作为库引入                    | 否（不在计划中）                                                                                                      | 是                       |
| 其他国家语言排版、直排          | 否（不在计划中）                                                                                                      | 否（有计划）             |

总而言之，对于我的博客，对于Web平台，我抄出了一个自己比较满意的方案。
