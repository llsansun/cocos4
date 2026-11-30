import { _decorator, Component } from 'cc';

const { ccclass, disallowMultiple, property } = _decorator;

@ccclass('CocosPlaytestTarget')
@disallowMultiple
export class CocosPlaytestTarget extends Component {
    @property
    public targetId = '';
}
