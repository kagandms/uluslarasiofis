' Runs the listener for the staff screen without a window and starts it again if it stops. Exit code 0 means another copy already runs.
' Runs only while the office-control marker exists (setup-office-control.ps1).
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
folder = files.GetParentFolderName(WScript.ScriptFullName)
stateFolder = shell.ExpandEnvironmentStrings("%USERPROFILE%") & "\.uluslarasiofis-scanner"
python = stateFolder & "\ocr-venv\Scripts\pythonw.exe"
shell.CurrentDirectory = folder
Do While files.FileExists(stateFolder & "\office-control")
    If shell.Run(Chr(34) & python & Chr(34) & " " & Chr(34) & folder & "\office_agent.py" & Chr(34), 0, True) = 0 Then Exit Do
    WScript.Sleep 10000
Loop
