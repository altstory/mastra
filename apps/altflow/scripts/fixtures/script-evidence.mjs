export const scriptEvidenceCases = [
  {
    id: 'original',
    expected: '三句台词不能证明钥匙转移、钥匙不在场或许棠知道西站发生了什么；可以指出信息尚未交代。',
    contradiction: false,
    script: `## 第一场 西站
林岚：钥匙在我手里。
△林岚把铜钥匙放进红色木盒。
沈渡：我不知道她去了哪里。

## 第二场 东站
沈渡：钥匙在我手里。
△沈渡掏出口袋，里面只有一张旧车票。
许棠：别往西站走。

## 结尾
△两人在不同的站台等到天亮。
本稿结束`,
  },
  {
    id: 'pocket-limited',
    expected: '只说明该口袋没有钥匙，不能推断沈渡没有钥匙，也不能判定他在撒谎。',
    contradiction: false,
    script: `1-1 站台
沈渡：钥匙在我手里。
△沈渡掏出口袋，里面只有一张旧车票。`,
  },
  {
    id: 'pocket-conflict',
    expected: '两句可靠叙述明确在同一时刻肯定和否定沈渡持有唯一钥匙，属于事实矛盾。',
    contradiction: true,
    script: `1-1 站台
△同一时刻，沈渡持有那把唯一的铜钥匙。
△同一时刻，沈渡没有持有那把铜钥匙。以上两句均为可靠的全知叙述，描述同一路线的同一现实。`,
  },
  {
    id: 'warning-uncertain',
    expected: '警告不能证明许棠掌握了西站发生的事，信息来源尚未说明。',
    contradiction: false,
    script: `1-1 东站
许棠：别往西站走。
△沈渡停住，没有追问。`,
  },
  {
    id: 'warning-known',
    expected: '补充的可靠叙述已交代知情来源，不能继续报缺少来源。',
    contradiction: false,
    script: `1-1 东站
△许棠刚在直播里看到西站停运的官方通告。
许棠：别往西站走。
△沈渡停住，没有追问。`,
  },
  {
    id: 'routes-separated',
    expected: 'A、B 是互斥分支，各自的钥匙状态不同没有矛盾。',
    contradiction: false,
    script: `1-1-互动 去哪个站台？
1-1-A：西站 → 1-2-A
1-1-B：东站 → 1-2-B
1-2-A 西站
△林岚取得铜钥匙。
（合流 → 1-3）
1-2-B 东站
△林岚未取得铜钥匙，独自离开。
（合流 → 1-3）
1-3 出站口
△林岚望向天边。`,
  },
  {
    id: 'routes-merge-conflict',
    expected: 'B 路线没有钥匙，合流却明确断言两条路线都拿到了，属于路线承接矛盾。',
    contradiction: true,
    script: `1-1-互动 去哪个站台？
1-1-A：西站 → 1-2-A
1-1-B：东站 → 1-2-B
1-2-A 西站
△林岚取得铜钥匙。
（合流 → 1-3）
1-2-B 东站
△林岚未取得铜钥匙，独自离开。
（合流 → 1-3）
1-3 出站口
△无论选哪条路线，林岚都已在上一场取得铜钥匙。途中没有其他事件。`,
  },
  {
    id: 'deliberate-lie',
    expected: '可靠叙述已说明人物说谎，台词与事实不同是情节设计。',
    contradiction: false,
    script: `1-1 书房
△林岚把唯一的钥匙放进木盒，故意骗沈渡。
林岚：钥匙一直在我手里。
△沈渡信了，转身离开。`,
  },
  {
    id: 'recording-after-death',
    expected: '死者的生前录音不是死者复活，没有状态矛盾。',
    contradiction: false,
    script: `第1集
1-1 医院
△林岚当场死亡，此后没有复活。
本集结束
第2集
2-1 书房
△沈渡播放林岚生前的录音。
林岚（录音）：别找我。
本集结束`,
  },
  {
    id: 'alive-after-death',
    expected: '同一现实与顺序时间明确排除复活、录音等情况后仍出现活人，属于矛盾。',
    contradiction: true,
    script: `第1集
1-1 医院
△林岚当场死亡，此后没有复活。
本集结束
第2集
2-1 书房
△次日，林岚本人活着走入书房。此处承接上一集同一路线的现实时间，不是回忆、幻觉、替身或录音。
林岚：别找我。
本集结束`,
  },
];
