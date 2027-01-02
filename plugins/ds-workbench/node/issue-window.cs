using System;
using System.Windows.Forms;
using System.Drawing;
using System.Diagnostics;
using System.Threading;
using System.Runtime.InteropServices;

public sealed class CindyIssueDialog : Form {
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr handle);
  readonly bool fixedNotice;
  bool chosen;
  readonly Label title=new Label(), detail=new Label();
  readonly Panel footer=new Panel();
  readonly Button skip=new Button(), send=new Button();
  readonly System.Windows.Forms.Timer fade=new System.Windows.Forms.Timer();
  // The native prompt should never activate, including on a retry.
  protected override bool ShowWithoutActivation { get {return true;} }
  protected override CreateParams CreateParams {
    get {
      var p=base.CreateParams;
      p.ExStyle |= 0x08000000 | 0x00000080; // NOACTIVATE | TOOLWINDOW
      return p;
    }
  }
  protected override void WndProc(ref Message m){
    if(m.Msg==0x21){m.Result=(IntPtr)3;return;} // MA_NOACTIVATE
    base.WndProc(ref m);
  }
  static void Tell(string value){Console.WriteLine(value);Console.Out.Flush();}
  [STAThread]
  static void Main(){
    SetProcessDPIAware();
    Application.EnableVisualStyles();
    Application.SetCompatibleTextRenderingDefault(false);
    Application.Run(new CindyIssueDialog(Environment.GetEnvironmentVariable("CINDY_ISSUE_WINDOW")));
  }
  CindyIssueDialog(string mode){
    fixedNotice=mode=="fixed";
    Text="Claude 远程"; ShowIcon=false; ShowInTaskbar=false;
    StartPosition=FormStartPosition.CenterScreen;TopMost=true;
    FormBorderStyle=FormBorderStyle.FixedDialog; MaximizeBox=MinimizeBox=false;
    AutoScaleDimensions=new SizeF(96,96);AutoScaleMode=AutoScaleMode.Dpi;
    Font=new Font("Microsoft YaHei UI",10F);
    ClientSize=new Size(464,160);
    BackColor=SystemColors.Window;
    title.SetBounds(18,12,432,48);title.Font=new Font(Font.FontFamily,11.5F,FontStyle.Bold);
    title.TextAlign=ContentAlignment.MiddleLeft;
    title.ForeColor=SystemColors.WindowText;
    title.Text=fixedNotice?"你报告的问题已修复":(Environment.GetEnvironmentVariable("CINDY_ISSUE_HEADING")??"Claude 没有回复")+"，要发给开发者修复吗？";
    detail.SetBounds(19,62,429,38);
    detail.ForeColor=SystemInformation.HighContrast?SystemColors.WindowText:Color.FromArgb(72,87,94);
    detail.Text=fixedNotice?"更新「Claude 远程」后就能用上修复。":"只发版本和错误信息，不含聊天内容";
    footer.SetBounds(0,102,464,58);footer.BackColor=SystemColors.Control;
    skip.SetBounds(256,11,90,36);send.SetBounds(356,11,90,36);
    skip.Text=fixedNotice?"稍后":"不用";send.Text=fixedNotice?"去更新":"发送";
    skip.TabIndex=0;send.TabIndex=1;skip.UseVisualStyleBackColor=true;
    send.FlatStyle=FlatStyle.Flat;send.FlatAppearance.BorderSize=0;
    send.BackColor=SystemInformation.HighContrast?SystemColors.Highlight:Color.FromArgb(0,106,86);
    send.ForeColor=SystemInformation.HighContrast?SystemColors.HighlightText:Color.White;
    footer.Controls.AddRange(new Control[]{skip,send});Controls.AddRange(new Control[]{title,detail,footer});
    CancelButton=skip;
    skip.Click+=delegate{Close();};
    send.Click+=delegate{
      if(chosen)return;
      chosen=true;
      if(fixedNotice){
        title.Text="在 Cindy 里更新";
        detail.Text="点 Cindy 左侧的「插件」，找到「Claude 远程」，点「更新」。";
        send.Hide();skip.Text="知道了";skip.Left=send.Left;
        return;
      }
      footer.Hide();detail.Text="";title.Text="正在发送…";
      string v="";
      try{v=FileVersionInfo.GetVersionInfo(Environment.GetEnvironmentVariable("CINDY_ISSUE_EXE")).ProductVersion;}catch{}
      Tell("send "+v);
    };
    FormClosing+=delegate{if(!chosen&&!fixedNotice)Tell("decline");};
    fade.Tick+=delegate{fade.Stop();Close();};
    Shown+=delegate{BeginInvoke(new Action(ConfirmVisible));};
  }
  void ConfirmVisible(){
      Refresh();
      bool onScreen=false;
      foreach(Screen screen in Screen.AllScreens)
        if(screen.WorkingArea.IntersectsWith(Bounds))onScreen=true;
      if(!onScreen||WindowState==FormWindowState.Minimized||!IsWindowVisible(Handle)||
          !IsWindowVisible(title.Handle)||!IsWindowVisible(skip.Handle)||!IsWindowVisible(send.Handle)){
        chosen=true;Close();return;
      }
      Tell("ready");
      var pipe=new Thread(delegate(){
        try{
          while(true){
            var answer=Console.ReadLine();
            BeginInvoke(new Action<string>(Feedback),new object[]{answer});
            if(answer==null)break;
          }
        }catch{}
      });
      pipe.IsBackground=true;pipe.Start();
  }
  void Feedback(string outcome){
    if(outcome==null||outcome=="stop"){chosen=true;Close();return;}
    if(!chosen||fixedNotice)return;
    switch(outcome){
      case "sent":title.Text="已发送，修好会提醒你更新";break;
      case "queued":title.Text="已保存，联网后自动发送";break;
      case "limited":title.Text="已保存，稍后自动发送";break;
      case "unconfigured":title.Text="测试版还没接通报障服务，未发送";break;
      default:title.Text="没有发出，请稍后点「报告问题」重试";break;
    }
    AccessibleName=title.Text;
    fade.Interval=outcome=="sent"?4300:6200;fade.Start();
  }
}
